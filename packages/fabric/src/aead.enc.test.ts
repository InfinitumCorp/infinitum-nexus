/**
 * 512-bit encryption coverage for the FABRIC AEAD surface.
 *
 * The fixtures at the top were produced by the code as it stood before the
 * conversion (one AES-256-GCM layer, 32-bit key, scrypt(salt) password) so the
 * compatibility readers are pinned to real pre-change ciphertext.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { decryptAead, encryptAead, open, randomKey, seal } from "./aead.ts";

/** Old `encryptAead("legacy secret", "password")` output: salt(16) iv(12) tag(16) ct. */
const LEGACY_PASSWORD = "RPylNyQ4uP/ag+/XV4k8R8LV4N7xl251kwH1DQpc1GFlNAtbqVX3RkwM+O1K5jPnwIyDGOp7Ut5R";
/** Old `randomKey()` output (32 bytes) and `seal("legacy raw", key, "session-1")`. */
const LEGACY_KEY = "MZQleDCfkcZiWmiEWP4DEHpBf7PLTpPRXE+9jjmfrgQ=";
const LEGACY_RAW = "t5WlhS4r5dRlco7Hwihbx2xceycKjDbAUUSzUSzPsAbITC5HM9U=";

const KEY_BYTES = 64;

test("randomKey returns 512-bit key material", () => {
  const key = randomKey();
  assert.equal(key.length, KEY_BYTES);
  assert.notDeepEqual(randomKey(), randomKey());
});

test("sealed output does not contain the plaintext", () => {
  const plaintext = "the quick brown fox jumps";
  const sealed = seal(plaintext, randomKey(), "record-1");
  assert.ok(!sealed.includes(plaintext));
  assert.ok(!Buffer.from(sealed, "base64").toString("latin1").includes(plaintext));
  // And it is the current format, not a legacy look-alike.
  assert.equal(Buffer.from(sealed, "base64").subarray(0, 5).toString("ascii"), "IF512");
});

test("seal/open round-trip with a 64-byte key, bound AAD and a fresh iv", () => {
  const key = randomKey();
  const first = seal("hello", key, "session-1");
  const second = seal("hello", key, "session-1");
  assert.notEqual(first, second);
  assert.equal(open(first, key, "session-1"), "hello");
});

test("wrong AAD and wrong key are rejected", () => {
  const key = randomKey();
  const sealed = seal("hello", key, "session-1");
  assert.throws(() => open(sealed, key, "session-2"), /unable to authenticate|bad decrypt/i);
  assert.throws(() => open(sealed, randomKey(), "session-1"), /unable to authenticate|bad decrypt/i);
  assert.throws(() => open(sealed, key), /unable to authenticate|bad decrypt/i);
});

test("a flipped ciphertext byte is rejected", () => {
  const key = randomKey();
  const sealed = seal("hello world, a longer body", key, "session-1");
  const raw = Buffer.from(sealed, "base64");
  for (const index of [raw.length - 1, raw.length - 20, 20, 0]) {
    const flipped = Buffer.from(raw);
    flipped[index] = flipped[index]! ^ 0xff;
    assert.throws(() => open(flipped.toString("base64"), key, "session-1"), `byte ${index} must fail`);
  }
});

test("a short key is rejected and the error names 64 bytes", () => {
  assert.throws(() => seal("hello", Buffer.alloc(16)), /64 bytes/);
  assert.throws(() => seal("hello", randomBytes(64 + 1)), /64 bytes/);
  assert.throws(() => open(seal("hello", randomKey()), randomBytes(48)), /64 bytes/);
});

test("password encryption uses the 512-bit format", () => {
  const enc = encryptAead("secret", "password");
  assert.equal(Buffer.from(enc, "base64").subarray(0, 5).toString("ascii"), "IF512");
  assert.equal(Buffer.from(enc, "base64")[5], 3);
  assert.equal(decryptAead(enc, "password"), "secret");
});

test("password AAD is bound and wrong AAD fails", () => {
  const enc = encryptAead("secret", "password", "record-7");
  assert.equal(decryptAead(enc, "password", "record-7"), "secret");
  assert.throws(() => decryptAead(enc, "password", "record-8"));
  assert.throws(() => decryptAead(enc, "password"));
});

test("a hard-coded legacy password payload still decrypts", () => {
  assert.equal(decryptAead(LEGACY_PASSWORD, "password"), "legacy secret");
  assert.throws(() => decryptAead(LEGACY_PASSWORD, "other"));
});

test("a hard-coded legacy 32-byte-key payload still opens, and AAD still binds", () => {
  const key = Buffer.from(LEGACY_KEY, "base64");
  assert.equal(key.length, 32);
  assert.equal(open(LEGACY_RAW, key, "session-1"), "legacy raw");
  assert.throws(() => open(LEGACY_RAW, key, "session-2"));
  assert.throws(() => open(LEGACY_RAW, randomKey(), "session-1"));
});

test("a legacy password payload without AAD decodes to the same layout the old writer produced", () => {
  // Sanity check that LEGACY_PASSWORD really is the old layout, not something the new reader shaped.
  const raw = Buffer.from(LEGACY_PASSWORD, "base64");
  assert.equal(raw.subarray(0, 5).toString("ascii").startsWith("IF512"), false);
  const decipher = createDecipheriv("aes-256-gcm", scryptSync("password", raw.subarray(0, 16), 32), raw.subarray(16, 28));
  decipher.setAuthTag(raw.subarray(28, 44));
  assert.equal(Buffer.concat([decipher.update(raw.subarray(44)), decipher.final()]).toString("utf8"), "legacy secret");
});
