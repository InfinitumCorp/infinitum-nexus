/**
 * 512-bit encryption at rest: the two stores seal through `@infinitum/if512`, a 64-byte provider key
 * is used directly, a 32-byte one is expanded on write, and rows written before the change (one
 * layer, raw 32-byte key) still open. The legacy fixtures below rebuild the old layout byte for byte
 * instead of going through this package's own reader.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { EncryptedFileStorage, PostgresStorage } from "./index.ts";
import type { Organization, SqlDatabase } from "./index.ts";

const MIGRATION = readFileSync(new URL("../../../supabase/migrations/20261111_lbrnth_store.sql", import.meta.url), "utf8");
const ORG_ID = "org_1";

async function database(): Promise<{ pg: PGlite; db: SqlDatabase }> {
  const pg = new PGlite();
  await pg.exec("create role anon; create role authenticated;");
  await pg.exec(MIGRATION);
  const db: SqlDatabase = {
    query: (text, params) => pg.query(text, params) as never,
    transaction: fn => pg.transaction(tx => fn({ query: (text, params) => tx.query(text, params) as never })),
  };
  return { pg, db };
}

const org = (name = "Secret Client Name"): Organization => ({ id: ORG_ID, name, members: [{ cid: "cid_a", role: "owner" }], repositories: [], audit: [] });
const provider = (key: Uint8Array) => () => key;

/** The file layout exactly as this package wrote it before 512-bit encryption. */
function legacySnapshot(key: Uint8Array, organization: Organization): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`LBRNTH:1:${organization.id}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(organization), "utf8"), cipher.final()]);
  return JSON.stringify({ version: 1, organizations: [{ id: organization.id, nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }] });
}

/** The Postgres envelope exactly as this package wrote it, AAD bound to org id and revision. */
function legacyEnvelope(key: Uint8Array, organization: Organization, revision = 1) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`LBRNTH:pg:1:${organization.id}:${revision}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(organization), "utf8"), cipher.final()]);
  return { nonce, tag: cipher.getAuthTag(), ciphertext };
}

const flip = (bytes: Uint8Array, at: number) => {
  const out = Buffer.from(bytes);
  out[at] = out[at]! ^ 0x01;
  return out;
};

function withFile<T>(fn: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "lbrnth-enc-"));
  try { return fn(join(dir, "snapshot.json")); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a stored snapshot no longer holds the plaintext, and the nonce is version 2", () => {
  withFile(path => {
    const key = randomBytes(32);
    const storage = new EncryptedFileStorage(path, provider(key));
    storage.save([org()]);
    const raw = readFileSync(path, "utf8");
    assert.ok(!raw.includes("Secret Client Name"));
    assert.ok(!raw.includes("cid_a"));
    const row = JSON.parse(raw).organizations[0];
    const nonce = Buffer.from(row.nonce, "base64");
    // prefix(1) iv(12) tag1(16) tag2(16): two layers, both tags in the nonce, no AAD on the tag column.
    assert.equal(nonce[0], 2);
    assert.equal(nonce.length, 1 + 12 + 16 + 16);
    assert.equal(row.tag, "");
    assert.deepEqual(storage.load().map(o => o.name), ["Secret Client Name"]);
  });
});

test("a 64-byte provider key round-trips and is not interchangeable with a 32-byte one", () => {
  withFile(path => {
    const key = randomBytes(64);
    new EncryptedFileStorage(path, provider(key)).save([org()]);
    assert.deepEqual(new EncryptedFileStorage(path, provider(key)).load().map(o => o.name), ["Secret Client Name"]);
    // The same length as the layer keys, but a different pair: 64 bytes are split, a 32-byte key is expanded.
    assert.throws(() => new EncryptedFileStorage(path, provider(randomBytes(32))).load());
    assert.throws(() => new EncryptedFileStorage(path, provider(key.subarray(0, 32))).load());
  });
});

test("a 32-byte provider key still opens a snapshot the old code wrote, and the next save is v2", () => {
  withFile(path => {
    const key = randomBytes(32);
    writeFileSync(path, legacySnapshot(key, org("written before 512-bit")));
    const storage = new EncryptedFileStorage(path, provider(key));
    assert.deepEqual(storage.load().map(o => o.name), ["written before 512-bit"]);
    storage.save(storage.load());
    const row = JSON.parse(readFileSync(path, "utf8")).organizations[0];
    assert.equal(Buffer.from(row.nonce, "base64")[0], 2, "the rewrite migrated the row");
    assert.deepEqual(new EncryptedFileStorage(path, provider(key)).load().map(o => o.name), ["written before 512-bit"]);
    // Still the raw key: 512-bit material from a 32-byte key is not derived from any other key.
    assert.throws(() => new EncryptedFileStorage(path, provider(key.subarray(0, 16))).load());
  });
});

test("tampering a v2 or a legacy snapshot still fails the tag check", () => {
  withFile(path => {
    const key = randomBytes(32);
    const storage = new EncryptedFileStorage(path, provider(key));
    storage.save([org()]);
    const raw = readFileSync(path, "utf8");
    for (const mutate of [
      (row: { nonce: string }) => { row.nonce = flip(Buffer.from(row.nonce, "base64"), 20).toString("base64"); }, // outer tag
      (row: { nonce: string }) => { row.nonce = flip(Buffer.from(row.nonce, "base64"), 6).toString("base64"); }, // inner tag
      (row: { nonce: string }) => { row.nonce = flip(Buffer.from(row.nonce, "base64"), 2).toString("base64"); }, // iv
      (row: { ciphertext: string }) => { row.ciphertext = flip(Buffer.from(row.ciphertext, "base64"), 0).toString("base64"); },
      (row: { nonce: string }) => { row.nonce = row.nonce.slice(0, -4) + "AAAA"; }, // truncated
    ]) {
      const file = JSON.parse(raw);
      mutate(file.organizations[0]);
      writeFileSync(path, JSON.stringify(file));
      assert.throws(() => storage.load());
    }
    writeFileSync(path, legacySnapshot(key, org()));
    const legacy = JSON.parse(readFileSync(path, "utf8"));
    legacy.organizations[0].ciphertext = flip(Buffer.from(legacy.organizations[0].ciphertext, "base64"), 0).toString("base64");
    writeFileSync(path, JSON.stringify(legacy));
    assert.throws(() => storage.load());
  });
});

test("an unknown format prefix and a wrong-size provider key fail instead of guessing", () => {
  withFile(path => {
    const key = randomBytes(32);
    const file = JSON.parse(legacySnapshot(key, org()));
    file.organizations[0].nonce = Buffer.from(`\x07${Buffer.from(file.organizations[0].nonce, "base64").toString("latin1")}`, "latin1").toString("base64");
    writeFileSync(path, JSON.stringify(file));
    // An unknown prefix with a 16-byte row falls through to the legacy reader, which the length check rejects.
    assert.throws(() => new EncryptedFileStorage(path, provider(key)).load());
  });
  withFile(path => {
    new EncryptedFileStorage(path, provider(randomBytes(16))).save([org()]);
    assert.throws(() => new EncryptedFileStorage(path, provider(randomBytes(16))).load(), /32-byte|64-byte/);
  });
});

test("Postgres: rows are v2, a 64-byte key round-trips and a legacy envelope still opens", async () => {
  const { pg, db } = await database();
  const key = randomBytes(64);
  const a = new PostgresStorage(db, provider(key));
  await a.refresh();
  a.save([org()]);
  await a.flush();
  const row = (await pg.query<{ nonce: Uint8Array; tag: Uint8Array | null; ciphertext: Uint8Array }>("select nonce, tag, ciphertext from lbrnth.org_snapshots")).rows[0];
  assert.equal(Buffer.from(row.nonce)[0], 2);
  assert.ok(!Buffer.from(row.ciphertext).toString("latin1").includes("Secret Client Name"));
  const b = new PostgresStorage(db, provider(key));
  await b.refresh();
  assert.deepEqual(b.load().map(o => o.name), ["Secret Client Name"]);

  // A row sealed by the old code, with the old AAD, under a 32-byte key.
  const legacyKey = randomBytes(32);
  const envelope = legacyEnvelope(legacyKey, { ...org("old row"), id: "org_old" });
  await pg.query("insert into lbrnth.org_snapshots (org_id, revision, nonce, tag, ciphertext) values ('org_old', 1, $1, $2, $3)", [envelope.nonce, envelope.tag, envelope.ciphertext]);
  const c = new PostgresStorage(db, id => (id === "org_old" ? legacyKey : key));
  await c.refresh();
  assert.deepEqual(c.load().map(o => [o.id, o.name]), [[ORG_ID, "Secret Client Name"], ["org_old", "old row"]]);
  // Rewriting it migrates the row to v2, still under the same 32-byte key.
  c.save(c.load().map(o => (o.id === "org_old" ? { ...o, name: "migrated" } : o)));
  await c.flush();
  const migrated = (await pg.query<{ nonce: Uint8Array }>("select nonce from lbrnth.org_snapshots where org_id = 'org_old'")).rows[0];
  assert.equal(Buffer.from(migrated.nonce)[0], 2);
  const d = new PostgresStorage(db, id => (id === "org_old" ? legacyKey : key));
  await d.refresh();
  assert.equal(d.load()[1].name, "migrated");
});

test("Postgres: tampering a v2 row fails closed", async () => {
  const { pg, db } = await database();
  const storage = new PostgresStorage(db, provider(randomBytes(32)));
  await storage.refresh();
  storage.save([org()]);
  await storage.flush();
  const row = (await pg.query<{ nonce: Uint8Array; ciphertext: Uint8Array }>("select nonce, ciphertext from lbrnth.org_snapshots")).rows[0];
  const damaged = flip(row.ciphertext, 0);
  // The guard wants the revision to advance, so bump it in the same statement.
  await pg.query("update lbrnth.org_snapshots set revision = revision + 1, ciphertext = $1", [damaged]);
  await assert.rejects(new PostgresStorage(db, provider(randomBytes(32))).refresh(), /wrong key or tampered/);
});
