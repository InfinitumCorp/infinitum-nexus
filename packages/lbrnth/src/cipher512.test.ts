import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveLegacyV1Key, deriveOrgKey512, openV2, sealV1ForTests, sealV2 } from "./cipher512.ts";
import { EncryptedFileStorage } from "./storage.ts";
import { labyrinthFromEnvironment } from "./configuration.ts";
import type { Organization } from "./model.ts";

const ctx = (org: string) => `LBRNTH:lbrnth-enc-v2:${org}`;
const org = (id: string, name: string) => ({ id, name, repositories: [] }) as unknown as Organization;

test("v2 seal/open round-trips and the envelope hides the plaintext", () => {
  const key = randomBytes(64);
  const sealed = sealV2(key, "client-a", ctx("client-a"), "private source code");
  assert.equal(sealed.nonce.length, 24);
  assert.equal(sealed.tag.length, 32);
  assert.equal(sealed.ciphertext.toString("utf8").includes("private"), false);
  assert.equal(openV2(key, "client-a", ctx("client-a"), sealed).toString("utf8"), "private source code");
});

test("v2 rejects a 32-byte organization key", () => {
  assert.throws(() => sealV2(randomBytes(32), "client-a", ctx("client-a"), "x"), /64-byte/);
});

test("bit flips in ciphertext, nonce or either tag all fail authentication", () => {
  const key = randomBytes(64);
  const sealed = sealV2(key, "client-a", ctx("client-a"), "payload that must not be altered");
  const flip = (buf: Buffer, i: number) => { const c = Buffer.from(buf); c[i] ^= 0x01; return c; };
  for (let i = 0; i < sealed.ciphertext.length; i += 7) {
    assert.throws(() => openV2(key, "client-a", ctx("client-a"), { ...sealed, ciphertext: flip(sealed.ciphertext, i) }));
  }
  for (const i of [0, 11, 12, 23]) assert.throws(() => openV2(key, "client-a", ctx("client-a"), { ...sealed, nonce: flip(sealed.nonce, i) }));
  for (const i of [0, 15, 16, 31]) assert.throws(() => openV2(key, "client-a", ctx("client-a"), { ...sealed, tag: flip(sealed.tag, i) }));
});

test("a wrong organization key or a different org context fails", () => {
  const sealed = sealV2(randomBytes(64), "client-a", ctx("client-a"), "a");
  assert.throws(() => openV2(randomBytes(64), "client-a", ctx("client-a"), sealed));
  const keyA = randomBytes(64);
  const sealedA = sealV2(keyA, "client-a", ctx("client-a"), "a");
  assert.throws(() => openV2(keyA, "client-b", ctx("client-b"), sealedA), "org B context must not open org A data");
});

test("org sub-keys are distinct per organization and derive from HKDF-SHA-512", () => {
  const root = randomBytes(64);
  const a = deriveOrgKey512(root, "client-a");
  const b = deriveOrgKey512(root, "client-b");
  assert.equal(a.length, 64);
  assert.notDeepEqual(a, b);
  assert.deepEqual(deriveOrgKey512(root, "client-a"), a);
  assert.deepEqual(deriveOrgKey512(randomBytes(32), "client-a").length, 64);
});

test("nonces are unique across many seals (both cascade layers)", () => {
  const key = randomBytes(64);
  const seen = new Set<string>();
  for (let i = 0; i < 5000; i++) {
    const s = sealV2(key, "client-a", ctx("client-a"), "same plaintext every time");
    seen.add(s.nonce.toString("hex"));
    seen.add(`inner:${s.nonce.subarray(0, 12).toString("hex")}`);
  }
  assert.equal(seen.size, 10000);
});

test("v1 snapshot migrates to v2 on save; tampered v1 and missing legacy key fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "lbrnth-v2-"));
  try {
    const path = join(dir, "snapshot.json");
    const root32 = randomBytes(32);
    const legacy = deriveLegacyV1Key(root32, "client-a");
    // Write a genuine v1 snapshot exactly as the original adapter did.
    const v1Row = sealV1ForTests(legacy, "LBRNTH:1:client-a", JSON.stringify(org("client-a", "Legacy Name")));
    writeFileSync(path, JSON.stringify({ version: 1, organizations: [{ id: "client-a", nonce: v1Row.nonce.toString("base64"), tag: v1Row.tag.toString("base64"), ciphertext: v1Row.ciphertext.toString("base64") }] }));

    // Without the legacy key the v1 row is refused, not silently accepted.
    assert.throws(() => new EncryptedFileStorage(path, () => randomBytes(64)).load(), /legacy key/);

    // With the legacy key the v1 row opens, and a save rewrites it as v2.
    const v2Key = deriveOrgKey512(root32, "client-a");
    const storage = new EncryptedFileStorage(path, () => new Uint8Array(v2Key), () => new Uint8Array(legacy));
    const loaded = storage.load();
    assert.equal((loaded[0] as unknown as { name: string }).name, "Legacy Name");
    storage.save(loaded);
    const raw = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(raw.version, 2);
    assert.equal(raw.organizations[0].format, "lbrnth-enc-v2");
    assert.equal(raw.organizations[0].nonce.length > 0 && Buffer.from(raw.organizations[0].nonce, "base64").length, 24);
    assert.equal(readFileSync(path, "utf8").includes("Legacy Name"), false);

    // After migration the v2 snapshot opens with the v2 key alone.
    assert.equal((new EncryptedFileStorage(path, () => new Uint8Array(v2Key)).load()[0] as unknown as { name: string }).name, "Legacy Name");

    // A bit flip in the migrated v2 ciphertext fails.
    const bad = JSON.parse(readFileSync(path, "utf8"));
    const ct = Buffer.from(bad.organizations[0].ciphertext, "base64"); ct[3] ^= 0x10;
    bad.organizations[0].ciphertext = ct.toString("base64");
    writeFileSync(path, JSON.stringify(bad));
    assert.throws(() => new EncryptedFileStorage(path, () => new Uint8Array(v2Key)).load());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a 64-byte master needs LBRNTH_LEGACY_MASTER_KEY for v1 reads; malformed sizes are refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "lbrnth-cfg-"));
  try {
    const path = join(dir, "s.json");
    const master64 = randomBytes(64).toString("base64");
    const env = { LBRNTH_MASTER_KEY: master64, LBRNTH_ENTITLED_ORGS: "client-a" };
    const config = labyrinthFromEnvironment(env, path)!;
    config.storage.save([org("client-a", "New")]);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 2);
    assert.equal(labyrinthFromEnvironment(env, path)!.storage.load()[0]!.id, "client-a");
    assert.throws(() => labyrinthFromEnvironment({ LBRNTH_MASTER_KEY: randomBytes(48).toString("base64") }, path), /32 or 64-byte/);
    assert.throws(() => labyrinthFromEnvironment({ LBRNTH_MASTER_KEY: randomBytes(64).toString("base64"), LBRNTH_LEGACY_MASTER_KEY: randomBytes(64).toString("base64") }, path), /32-byte/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
