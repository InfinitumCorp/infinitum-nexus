// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { sign, verify, signedHeaders } from "./signing.ts";

const NONCE = "0123456789abcdef0123456789abcdef";

test("sign and signedHeaders refuse an empty secret", () => {
  assert.throws(() => sign("", 1, NONCE, "{}"), /non-empty/);
  assert.throws(() => signedHeaders("k", "", "{}"), /non-empty/);
});

test("verify rejects empty secret and non-string inputs without throwing", () => {
  const sig = sign("s3cret", 1, NONCE, "{}");
  assert.equal(verify("s3cret", 1, NONCE, "{}", sig), true);
  assert.equal(verify("", 1, NONCE, "{}", sig), false);
  assert.equal(verify("s3cret", 1, NONCE, "{}", undefined as unknown as string), false);
  assert.equal(verify("s3cret", 1, undefined as unknown as string, "{}", sig), false);
});
