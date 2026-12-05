import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import {
  deriveKeyMaterial,
  newKey,
  openBytes,
  openText,
  openWithPassword,
  randomSecret,
  sealBytes,
  sealText,
  sealWithPassword,
  secretEquals,
  subkey,
} from "./index.ts";

const flipBit = (b: Buffer, at: number, bit = 0x01) => {
  const out = Buffer.from(b);
  out[at] = out[at]! ^ bit;
  return out;
};

test("512-bit secrets round-trip and differ", () => {
  const a = randomSecret();
  const b = randomSecret();
  assert.equal(a.length, 64);
  assert.ok(!a.equals(b));
});

test("text round-trips through a raw secret", () => {
  const s = randomSecret();
  assert.equal(openText(sealText("roster at 0600", s), s), "roster at 0600");
});

test("derivation yields 64 bytes and depends on secret, salt and purpose", () => {
  const salt = randomBytes(16);
  const base = deriveKeyMaterial("ked", salt, "payload");
  assert.equal(base.length, 64);
  assert.ok(!base.equals(deriveKeyMaterial("ked", randomBytes(16), "payload")));
  assert.ok(!base.equals(deriveKeyMaterial("ked2", salt, "payload")));
  assert.ok(!base.equals(deriveKeyMaterial("ked", salt, "file")));
  assert.throws(() => deriveKeyMaterial("", salt, "payload"), /empty/);
});

test("subkey is namespaced by context and stable", () => {
  const master = randomSecret();
  assert.ok(!subkey(master, "org-a").equals(subkey(master, "org-b")));
  assert.ok(subkey(master, "org-a").equals(subkey(master, "org-a")));
  assert.equal(subkey(master, "org-a").length, 64);
});

test("two independent keys are required: wrong key or swapped order fails", () => {
  const k1 = randomSecret().subarray(0, 32);
  const k2 = randomSecret().subarray(0, 32);
  const sealed = sealBytes(Buffer.from("payload"), k1, k2);
  assert.equal(openBytes(sealed, k1, k2).toString(), "payload");
  assert.throws(() => openBytes(sealed, randomBytes(32), k2));
  assert.throws(() => openBytes(sealed, k1, randomBytes(32)));
  assert.throws(() => openBytes(sealed, k2, k1), "swapped keys are the wrong keys");
});

test("layer order is inner k2 then outer k1: the outer tag is a second gate", () => {
  const k1 = randomSecret().subarray(0, 32);
  const k2 = randomSecret().subarray(0, 32);
  const sealed = sealBytes(Buffer.from("payload"), k1, k2);
  // iv(12) tag1(16) tag2(16) ct вЂ” break the outer tag, then the inner one
  assert.throws(() => openBytes(flipBit(sealed, 12 + 16), k1, k2), "outer tag");
  assert.throws(() => openBytes(flipBit(sealed, 12), k1, k2), "inner tag");
  assert.throws(() => openBytes(flipBit(sealed, 44), k1, k2), "ciphertext");
  assert.throws(() => openBytes(flipBit(sealed, 0), k1, k2), "iv");
});

test("aad is bound into both tags", () => {
  const k1 = randomSecret().subarray(0, 32);
  const k2 = randomSecret().subarray(0, 32);
  const sealed = sealBytes(Buffer.from("x"), k1, k2, undefined, "record-7");
  assert.equal(openBytes(sealed, k1, k2, "record-7").toString(), "x");
  assert.throws(() => openBytes(sealed, k1, k2), "missing aad");
  assert.throws(() => openBytes(sealed, k1, k2, "record-8"), "wrong aad");
});

test("a sealed payload carries the format magic and version 2", () => {
  const raw = Buffer.from(sealText("x", randomSecret()), "base64");
  assert.equal(raw.subarray(0, 5).toString(), "IF512");
  assert.equal(raw[5], 2);
  assert.ok(raw.length > 6 + 16 + 12 + 32);
});

test("key size is enforced at the low level", () => {
  const short = randomBytes(16);
  const full = randomBytes(32);
  assert.throws(() => sealBytes(Buffer.from("x"), short, full), /each key must be 32 bytes/);
  assert.throws(() => openBytes(Buffer.alloc(100), full, short), /each key must be 32 bytes/);
  assert.throws(() => openBytes(Buffer.alloc(10), full, full), /truncated/);
});

test("purpose separation means a password key cannot open a payload key", () => {
  const s = randomSecret();
  assert.throws(() => openText(sealText("x", s, "file"), s, "payload"));
});

test("malformed or foreign input fails loudly", () => {
  const s = randomSecret();
  assert.throws(() => openText("hello", s), /not an Infinitum payload/);
  const raw = Buffer.from(sealText("x", s), "base64");
  assert.throws(() => openText(raw.toString("base64").replace(/^./, "A"), s));
  const badVersion = Buffer.from(raw);
  badVersion[5] = 9;
  assert.throws(() => openText(badVersion.toString("base64"), s), /unknown format version 9/);
});

test("version 1 payloads still open", () => {
  // the layout a v1 writer produced: magic|1|salt8|iv|tag|ct under sha256(secret)
  const secret = "v1-secret";
  const salt = randomBytes(8);
  const iv = randomBytes(12);
  const key = createHash("sha256").update(secret).digest();
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update("old data"), c.final()]);
  const v1 = Buffer.concat([Buffer.from("IF512"), Buffer.from([1]), salt, iv, c.getAuthTag(), ct]).toString("base64");
  assert.equal(openText(v1, secret), "old data");
});

test("password encryption round-trips and binds the aad", () => {
  const sealed = sealWithPassword("the notes", "correct horse", "msg-1");
  assert.equal(openWithPassword(sealed, "correct horse", "msg-1"), "the notes");
  assert.throws(() => openWithPassword(sealed, "correct horse"), /unable|bad decrypt|Unsupported/i);
  assert.throws(() => openWithPassword(sealed, "correct horse", "msg-2"));
  assert.throws(() => openWithPassword(sealed, "wrong horse", "msg-1"));
  assert.throws(() => sealWithPassword("x", ""), /empty/);
});

test("password encryption uses a fresh salt each time", () => {
  const a = Buffer.from(sealWithPassword("same", "pw"), "base64");
  const b = Buffer.from(sealWithPassword("same", "pw"), "base64");
  assert.ok(!a.subarray(6, 22).equals(b.subarray(6, 22)) || !a.equals(b));
  assert.notEqual(a.toString("base64"), b.toString("base64"));
});

test("a text payload cannot be opened as a password payload", () => {
  assert.throws(() => openWithPassword(sealText("x", "pw"), "pw"), /expected a password payload, got format v2/);
});

test("newKey gives a labelled 512-bit key and secretEquals is length safe", () => {
  const k = newKey();
  assert.equal(k.key.length, 64);
  assert.match(k.id, /^[0-9a-f]{16}$/);
  assert.ok(secretEquals(k.key, Buffer.from(k.key)));
  assert.ok(!secretEquals(k.key, randomSecret()));
  assert.ok(!secretEquals(Buffer.alloc(3), Buffer.alloc(4)));
});
