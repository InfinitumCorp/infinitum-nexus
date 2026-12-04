import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";

/**
 * Signed-commit verification (Labyrinth item 8). Ed25519 over a domain-separated commit id.
 * A commit id already hashes the commit's tree, parent, author, message and time, so signing
 * the id signs the whole commit. A signature counts only when the signing key is registered
 * to the commit's author (a member's CID), so a key from one tenant cannot vouch for another
 * tenant's commits.
 */

const DOMAIN = "lbrnth-commit-v1:";
const MAX_PEM_LENGTH = 4096;
const COMMIT_ID = /^[0-9a-f]{128}$/;
const MAX_SIGNATURE_BYTES = 64;

export type CommitSignatureReason =
  | "unsigned"
  | "malformed-signature"
  | "unsupported-key"
  | "unknown-key-for-author"
  | "bad-signature"
  | "verified";

export interface CommitSignatureCheck {
  readonly verified: boolean;
  readonly reason: CommitSignatureReason;
  /** Matching registered key, as a SHA-512 fingerprint of its SPKI DER (safe to display). */
  readonly keyFingerprint: string | null;
}

export function commitSigningPayload(commitId: string): Buffer {
  if (!COMMIT_ID.test(commitId)) throw new RangeError("commit id must be 128 lowercase hex characters");
  return Buffer.from(DOMAIN + commitId, "utf8");
}

/** Signs a commit id with an Ed25519 private key (PKCS#8 PEM). Returns base64 (64-byte signature). */
export function signCommit(privateKeyPem: string, commitId: string): string {
  if (privateKeyPem.length > MAX_PEM_LENGTH) throw new RangeError("private key too large");
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new RangeError("commit signing requires an Ed25519 key");
  return sign(null, commitSigningPayload(commitId), key).toString("base64");
}

/** Public key fingerprint: SHA-512 over SPKI DER, first 32 hex characters. */
export function publicKeyFingerprint(key: KeyObject): string {
  return createHash("sha512").update(key.export({ type: "spki", format: "der" })).digest("hex").slice(0, 32);
}

function parseEd25519(pem: string): KeyObject | null {
  if (typeof pem !== "string" || pem.length > MAX_PEM_LENGTH) return null;
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === "ed25519" ? key : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a commit signature against the keys registered to the commit's author only.
 * `registeredKeys` maps a member CID to that member's public keys (SPKI PEM).
 */
export function verifyCommitSignature(input: {
  commitId: string;
  author: string;
  signature: string | null | undefined;
  registeredKeys: ReadonlyMap<string, readonly string[]>;
}): CommitSignatureCheck {
  const none = (reason: CommitSignatureReason): CommitSignatureCheck => ({ verified: false, reason, keyFingerprint: null });
  if (input.signature === null || input.signature === undefined || input.signature === "") return none("unsigned");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(input.signature)) return none("malformed-signature");
  const bytes = Buffer.from(input.signature, "base64");
  if (bytes.length !== MAX_SIGNATURE_BYTES) return none("malformed-signature");
  const pems = input.registeredKeys.get(input.author) ?? [];
  const keys = pems.map(parseEd25519);
  if (pems.length === 0) return none("unknown-key-for-author");
  if (keys.some(k => k === null)) return none("unsupported-key");
  const payload = commitSigningPayload(input.commitId);
  for (const key of keys as KeyObject[]) {
    if (verify(null, payload, key, bytes)) return { verified: true, reason: "verified", keyFingerprint: publicKeyFingerprint(key) };
  }
  return none("bad-signature");
}
