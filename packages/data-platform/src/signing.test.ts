// © Infinitum Corporation®. All rights reserved.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SIGNATURE_VERSION, sign, signedHeaders, verify } from "./signing.ts";

const NONCE = "0123456789abcdef0123456789abcdef";

test("sign is deterministic and verify accepts it", () => {
  const sig = sign("s3cret", 1700000000, NONCE, "{}");
  assert.equal(sig, sign("s3cret", 1700000000, NONCE, "{}"));
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(verify("s3cret", 1700000000, NONCE, "{}", sig), true);
  assert.equal(SIGNATURE_VERSION, "v1");
});

test("verify rejects any tampered input", () => {
  const sig = sign("s3cret", 1700000000, NONCE, "{}");
  assert.equal(verify("other", 1700000000, NONCE, "{}", sig), false);
  assert.equal(verify("s3cret", 1700000001, NONCE, "{}", sig), false);
  assert.equal(verify("s3cret", 1700000000, "f".repeat(32), "{}", sig), false);
  assert.equal(verify("s3cret", 1700000000, NONCE, '{"a":1}', sig), false);
});

test("verify rejects malformed signatures and nonces without throwing", () => {
  const sig = sign("s3cret", 1700000000, NONCE, "{}");
  assert.equal(verify("s3cret", 1700000000, NONCE, "{}", sig.slice(0, 62)), false);
  assert.equal(verify("s3cret", 1700000000, NONCE, "{}", sig.toUpperCase()), false);
  assert.equal(verify("s3cret", 1700000000, NONCE, "{}", ""), false);
  const shortNonce = "abc123";
  assert.equal(verify("s3cret", 1700000000, shortNonce, "{}", sign("s3cret", 1700000000, shortNonce, "{}")), false);
  const longNonce = "a".repeat(65);
  assert.equal(verify("s3cret", 1700000000, longNonce, "{}", sign("s3cret", 1700000000, longNonce, "{}")), false);
});

test("signedHeaders produce a verifiable, unique-nonce request", () => {
  const body = '{"x":1}';
  const h = signedHeaders("key_1", "s3cret", body, 1700000000999);
  assert.equal(h["x-infinitum-key"], "key_1");
  assert.equal(h["x-infinitum-timestamp"], "1700000000");
  assert.equal(h["content-type"], "application/json");
  assert.equal(verify("s3cret", 1700000000, h["x-infinitum-nonce"]!, body, h["x-infinitum-signature"]!), true);
  const h2 = signedHeaders("key_1", "s3cret", body, 1700000000999);
  assert.notEqual(h["x-infinitum-nonce"], h2["x-infinitum-nonce"]);
});
