/**
 * Tests for the vendored inf512-v1 reference envelope.
 *
 * Every known-answer value comes from the shared frozen vector file
 * `third_party/inf512-v1/vectors/inf512-v1.json` — the cross-language contract.
 * On top of the KATs: round-trip through this package's re-export, tamper (one
 * flipped byte must fail), wrong key, wrong info string, migration of legacy
 * plaintext, and Node ↔ WebCrypto parity for the GCM path.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { format as F, node as N, web } from "./index.ts";

const V: {
  sha512: { input: string; digest: string }[];
  hmacSha512: { key: string; data: string; mac: string }[];
  hkdfSha512: { master: string; salt: string; info: string; length: number; okm: string }[];
  gcm: { master: string; info: string; salt: string; nonce: string; plaintext: string; envelope: string }[];
  xtsRaw: { key: string; tweak: string; plaintext: string; ciphertext: string }[];
  xtsEnvelope: { master: string; info: string; salt: string; tweak: string; plaintext: string; envelope: string }[];
  argon2idMaster: { password: string; salt: string; info: string; memoryKiB: number; passes: number; parallelism: number; master: string }[];
  negative: { xtsEqualHalvesKey: string };
} = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../third_party/inf512-v1/vectors/inf512-v1.json", import.meta.url)), "utf8"),
) as never;

const h = (s: string) => new Uint8Array(Buffer.from(s, "hex"));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const enc = new TextEncoder();

const MASTER = N.randomMaster();
const INFO = F.infoString("infinitum-nexus", "records", "row-42");
const PT = enc.encode("attacked at dawn, the payload holds");

test("known answers: sha512 / hmacSha512 / hkdfSha512", () => {
  for (const v of V.sha512) assert.equal(hex(N.sha512(h(v.input))), v.digest);
  for (const v of V.hmacSha512) assert.equal(hex(N.hmacSha512(h(v.key), h(v.data))), v.mac);
  for (const v of V.hkdfSha512) assert.equal(hex(N.hkdfSha512(h(v.master), h(v.salt), v.info, v.length)), v.okm);
});

test("hkdf cross-checked against an independent RFC 5869 construction", () => {
  const v = V.hkdfSha512[1]!;
  const prk = N.hmacSha512(h(v.salt), h(v.master));
  let t: Uint8Array = new Uint8Array(0);
  const out: number[] = [];
  for (let i = 1; out.length < v.length; i++) {
    t = N.hmacSha512(prk, Uint8Array.from([...t, ...Buffer.from(v.info, "utf8"), i]));
    out.push(...t);
  }
  assert.equal(hex(Uint8Array.from(out.slice(0, v.length))), v.okm);
});

test("GCM envelope vectors reproduce byte for byte and round-trip through the re-export", () => {
  for (const v of V.gcm) {
    const o = { salt: h(v.salt), nonce: h(v.nonce) };
    assert.equal(hex(N.sealGcm(h(v.master), v.info, h(v.plaintext), o)), v.envelope);
    assert.equal(hex(N.openGcm(h(v.master), v.info, h(v.envelope))), v.plaintext);
    // The same bytes opened through this package's entry point.
    assert.equal(hex(N.openGcm(MASTER, F.infoString("infinitum-nexus", "records", "other"), N.sealGcm(MASTER, F.infoString("infinitum-nexus", "records", "other"), PT))), hex(PT));
  }
});

test("XTS raw and XTS+HMAC envelope vectors reproduce byte for byte", () => {
  const r = V.xtsRaw[0]!;
  assert.equal(hex(N.xtsRaw(h(r.key), h(r.tweak), h(r.plaintext), true)), r.ciphertext);
  assert.equal(hex(N.xtsRaw(h(r.key), h(r.tweak), h(r.ciphertext), false)), r.plaintext);
  for (const v of V.xtsEnvelope) {
    assert.equal(hex(N.sealXts(h(v.master), v.info, h(v.plaintext), h(v.tweak), { salt: h(v.salt) })), v.envelope);
    assert.equal(hex(N.openXts(h(v.master), v.info, h(v.envelope))), v.plaintext);
  }
});

test("IEEE 1619 XTS-AES-256 known vector prefix", () => {
  const k = h(
    "2718281828459045235360287471352662497757247093699959574966967627" +
      "3141592653589793238462643383279502884197169399375105820974944592",
  );
  const p = Uint8Array.from({ length: 512 }, (_, i) => i & 255);
  const c = N.xtsRaw(k, h("ff000000000000000000000000000000"), p, true);
  assert.equal(hex(c.subarray(0, 16)), "1c3b3a102f770386e4836c99e370cf9b");
});

test("argon2id RFC 9106 known answer derives the recorded master", () => {
  const a = V.argon2idMaster[0]!;
  const m = N.argon2idMaster(h(a.password), h(a.salt), a.info, { memory: a.memoryKiB, passes: a.passes, parallelism: a.parallelism });
  assert.equal(hex(m), a.master);
});

test("round-trip through the re-exported seal/open pair (GCM and XTS)", () => {
  const sealed = N.sealGcm(MASTER, INFO, PT);
  assert.deepEqual(N.openGcm(MASTER, INFO, sealed), PT);
  const tweak = N.tweakFromSector(7n);
  const xt = N.sealXts(MASTER, INFO, PT, tweak);
  assert.deepEqual(N.openXts(MASTER, INFO, xt), PT);
});

test("tamper: flipping one byte anywhere in an envelope fails to open", () => {
  for (const [seal, open] of [
    [() => N.sealGcm(MASTER, INFO, PT), N.openGcm],
    [() => N.sealXts(MASTER, INFO, PT, N.tweakFromSector(3n)), N.openXts],
  ] as const) {
    const e = seal();
    for (const i of [0, 5, 10, 45, e.length - 1]) {
      const t = e.slice();
      t[i] ^= 1;
      assert.throws(() => open(MASTER, INFO, t), `byte ${i} flipped must fail`);
    }
  }
});

test("wrong master key fails to open both algorithms", () => {
  for (const [seal, open] of [
    [() => N.sealGcm(MASTER, INFO, PT), N.openGcm],
    [() => N.sealXts(MASTER, INFO, PT, N.tweakFromSector(3n)), N.openXts],
  ] as const) {
    const e = seal();
    assert.throws(() => open(N.randomMaster(), INFO, e), "wrong key must fail");
  }
});

test("wrong info string fails to open both algorithms", () => {
  for (const [seal, open] of [
    [() => N.sealGcm(MASTER, INFO, PT), N.openGcm],
    [() => N.sealXts(MASTER, INFO, PT, N.tweakFromSector(3n)), N.openXts],
  ] as const) {
    const e = seal();
    assert.throws(() => open(MASTER, INFO + "x", e), "wrong info must fail");
  }
});

test("negative vector: equal XTS halves are rejected; short master rejected", () => {
  const k = h(V.negative.xtsEqualHalvesKey);
  assert.throws(() => N.xtsRaw(k, new Uint8Array(16), new Uint8Array(32), true), /equal/);
  assert.throws(() => N.sealGcm(new Uint8Array(32), INFO, PT), "32-byte master must fail");
});

test("migration: plaintext wraps once and a sealed envelope is left alone", () => {
  const env = N.migrateToGcm(MASTER, INFO, PT);
  assert.deepEqual(N.openGcm(MASTER, INFO, env), PT);
  assert.deepEqual(N.migrateToGcm(MASTER, INFO, env), env, "already-sealed bytes must pass through untouched");
});

test("web parity: WebCrypto produces identical GCM envelopes to Node", async () => {
  const W = await web;
  for (const v of V.gcm) {
    const o = { salt: h(v.salt), nonce: h(v.nonce) };
    assert.equal(hex(await W.sealGcm(h(v.master), v.info, h(v.plaintext), o)), v.envelope);
    assert.equal(hex(await W.openGcm(h(v.master), v.info, h(v.envelope))), v.plaintext);
  }
  const fresh = N.sealGcm(MASTER, INFO, PT);
  assert.deepEqual(await W.openGcm(MASTER, INFO, fresh), PT, "Node seals what WebCrypto opens");
  const webSealed = await W.sealGcm(MASTER, INFO, PT);
  assert.deepEqual(N.openGcm(MASTER, INFO, webSealed), PT, "WebCrypto seals what Node opens");
});

test("web hash parity: sha512 and hmacSha512 match Node", async () => {
  const W = await web;
  assert.equal(hex(await W.sha512(PT)), hex(N.sha512(PT)));
  assert.equal(hex(await W.hmacSha512(MASTER, PT)), hex(N.hmacSha512(MASTER, PT)));
});

test("nonce/salt uniqueness across many seals", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) seen.add(hex(N.sealGcm(MASTER, INFO, PT).subarray(8, 52)));
  assert.equal(seen.size, 200);
});
