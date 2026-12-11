import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { open, seal } from "./envelope.ts";

const aad = (layer: "outer" | "inner") => Buffer.from(`org_1:${layer}`);

/** An envelope from before v2: a random 12-byte iv in the nonce, the tag in its own column. */
function original(key: Buffer, firstByte: number) {
  const iv = randomBytes(12);
  iv[0] = firstByte;
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad("outer"));
  const ciphertext = Buffer.concat([cipher.update("original row", "utf8"), cipher.final()]);
  return { nonce: iv, tag: cipher.getAuthTag(), ciphertext };
}

test("an original envelope opens whatever its iv starts with, including the v2 prefix byte", () => {
  const key = randomBytes(32);
  for (const first of [0, 1, 2, 0x7f, 0xff]) {
    assert.equal(open(original(key, first), key, aad).toString("utf8"), "original row", `iv starting with ${first}`);
  }
});

test("v2 round-trips under a 64-byte key and refuses a 13-byte nonce that only looks like v2", () => {
  const key = randomBytes(64);
  const sealed = seal(Buffer.from("v2 row"), key, aad);
  assert.equal(sealed.nonce[0], 2);
  assert.equal(open(sealed, key, aad).toString("utf8"), "v2 row");
  assert.throws(() => open({ ...sealed, nonce: sealed.nonce.subarray(0, 13) }, key, aad), /Invalid encryption envelope|one-layer/);
});
