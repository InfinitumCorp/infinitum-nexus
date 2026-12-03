import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { commitSigningPayload, signCommit, verifyCommitSignature } from "./commit-signatures.ts";

// Ephemeral test keys generated per run; no key material is committed.
const alice = generateKeyPairSync("ed25519");
const mallory = generateKeyPairSync("ed25519");
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const alicePem = alice.publicKey.export({ type: "spki", format: "pem" }).toString();
const malloryPem = mallory.publicKey.export({ type: "spki", format: "pem" }).toString();
const rsaPem = rsa.publicKey.export({ type: "spki", format: "pem" }).toString();
const alicePrivate = alice.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const commitId = "a".repeat(128);
const other = "b".repeat(128);
const registry = new Map<string, readonly string[]>([["alice-cid", [alicePem]], ["bob-cid", [malloryPem]]]);

test("a commit signed by its author's registered key verifies", () => {
  const sig = signCommit(alicePrivate, commitId);
  const check = verifyCommitSignature({ commitId, author: "alice-cid", signature: sig, registeredKeys: registry });
  assert.equal(check.verified, true);
  assert.equal(check.reason, "verified");
  assert.match(check.keyFingerprint ?? "", /^[0-9a-f]{32}$/);
});

test("a valid signature by a key registered to another member does not verify", () => {
  const sig = signCommit(alicePrivate, commitId);
  const check = verifyCommitSignature({ commitId, author: "bob-cid", signature: sig, registeredKeys: registry });
  assert.equal(check.verified, false);
  assert.equal(check.reason, "bad-signature");
});

test("a signature does not transfer to another commit id, and unsigned or malformed input is labelled", () => {
  const sig = signCommit(alicePrivate, commitId);
  assert.equal(verifyCommitSignature({ commitId: other, author: "alice-cid", signature: sig, registeredKeys: registry }).reason, "bad-signature");
  assert.equal(verifyCommitSignature({ commitId, author: "alice-cid", signature: null, registeredKeys: registry }).reason, "unsigned");
  assert.equal(verifyCommitSignature({ commitId, author: "alice-cid", signature: "", registeredKeys: registry }).reason, "unsigned");
  assert.equal(verifyCommitSignature({ commitId, author: "alice-cid", signature: "not base64!", registeredKeys: registry }).reason, "malformed-signature");
  assert.equal(verifyCommitSignature({ commitId, author: "nobody", signature: sig, registeredKeys: registry }).reason, "unknown-key-for-author");
});

test("non-Ed25519 keys are refused, both for signing and as registered keys", () => {
  assert.throws(() => signCommit(rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), commitId), RangeError);
  const check = verifyCommitSignature({
    commitId, author: "rsa-cid", signature: signCommit(alicePrivate, commitId),
    registeredKeys: new Map([["rsa-cid", [rsaPem]]]),
  });
  assert.equal(check.reason, "unsupported-key");
});

test("tampering with the signed bytes is detected, and the payload is domain-separated", () => {
  const sig = signCommit(alicePrivate, commitId);
  const tampered = Buffer.from(sig, "base64"); tampered[0] = (tampered[0] as number) ^ 1;
  assert.equal(verifyCommitSignature({ commitId, author: "alice-cid", signature: tampered.toString("base64"), registeredKeys: registry }).reason, "bad-signature");
  assert.equal(commitSigningPayload(commitId).toString("utf8").startsWith("lbrnth-commit-v1:"), true);
  assert.throws(() => commitSigningPayload("xyz"), RangeError);
});
