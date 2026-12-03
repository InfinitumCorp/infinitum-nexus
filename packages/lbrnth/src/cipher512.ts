import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, createHash } from "node:crypto";

/**
 * LABYRINTH at-rest envelope "lbrnth-enc-v2".
 *
 * This is 512-bit key material, not a 512-bit cipher (there is no standard AES-512).
 * - Each organization key is 64 bytes (512 bits). Sub-keys are derived with HKDF-SHA-512 using
 *   distinct info labels per purpose and organization.
 * - Cascade: the plaintext is sealed with AES-256-GCM (key 1, 96-bit nonce), then that output is
 *   sealed with ChaCha20-Poly1305 (key 2, its own 96-bit nonce). Both auth tags are verified on read.
 * - Each seal draws fresh random nonces for both layers. Nonce reuse is never possible within one call.
 *
 * v1 ("LBRNTH:1", AES-256-GCM only, 32-byte HKDF-SHA-256 key) is read-only legacy: it is accepted
 * on load and rewritten as v2 on the next save.
 */
export const ENC_V2 = "lbrnth-enc-v2";
export const ORG_KEY_V2_BYTES = 64;
export const LEGACY_V1_KEY_BYTES = 32;

const GCM_NONCE = 12;
const GCM_TAG = 16;
const CHACHA_NONCE = 12;
const CHACHA_TAG = 16;
export const V2_NONCE_BYTES = GCM_NONCE + CHACHA_NONCE; // 24
export const V2_TAG_BYTES = GCM_TAG + CHACHA_TAG; // 32

/** Sealed v2 value. `nonce` = gcmNonce||chachaNonce, `tag` = gcmTag||chachaTag, `ciphertext` = chacha(gcm(plaintext)). */
export interface SealedV2 { nonce: Buffer; tag: Buffer; ciphertext: Buffer }

const hkdf512 = (ikm: Uint8Array, info: string, bytes: number, salt: Uint8Array = Buffer.alloc(0)) =>
  Buffer.from(hkdfSync("sha512", ikm, salt, info, bytes));

/** Per-organization 512-bit key from a host root secret (32 or 64 bytes). */
export function deriveOrgKey512(root: Uint8Array, orgId: string): Buffer {
  if (root.byteLength !== 32 && root.byteLength !== 64) throw new Error("Labyrinth root key must be 32 or 64 bytes");
  return hkdf512(root, `Infinitum/LBRNTH/v2/org-key/${orgId}`, ORG_KEY_V2_BYTES);
}

/** The v1 per-organization key, exactly as the original file adapter derived it. Legacy read only. */
export function deriveLegacyV1Key(root32: Uint8Array, orgId: string): Buffer {
  if (root32.byteLength !== 32) throw new Error("Legacy v1 key derivation needs the 32-byte root");
  return Buffer.from(hkdfSync("sha256", root32, "Infinitum/LBRNTH/v1", orgId, LEGACY_V1_KEY_BYTES));
}

function subKeys(orgKey: Uint8Array, orgId: string): { gcm: Buffer; chacha: Buffer } {
  if (orgKey.byteLength !== ORG_KEY_V2_BYTES) throw new Error("Labyrinth requires a 64-byte per-organization key");
  return {
    gcm: hkdf512(orgKey, `Infinitum/LBRNTH/v2/aes-256-gcm/${orgId}`, 32),
    chacha: hkdf512(orgKey, `Infinitum/LBRNTH/v2/chacha20-poly1305/${orgId}`, 32),
  };
}

/** Context binds ciphertext to its organization, format and (for Postgres) revision. Both layers get distinct labels. */
export function sealV2(orgKey: Uint8Array, orgId: string, context: string, plaintext: string | Buffer): SealedV2 {
  const keys = subKeys(orgKey, orgId);
  const gcmNonce = randomBytes(GCM_NONCE);
  const chachaNonce = randomBytes(CHACHA_NONCE);
  const inner = createCipheriv("aes-256-gcm", keys.gcm, gcmNonce, { authTagLength: GCM_TAG });
  inner.setAAD(Buffer.from(`${context}|layer=aes-256-gcm`));
  const innerCt = Buffer.concat([inner.update(plaintext), inner.final()]);
  const innerTag = inner.getAuthTag();
  const outer = createCipheriv("chacha20-poly1305", keys.chacha, chachaNonce, { authTagLength: CHACHA_TAG });
  outer.setAAD(Buffer.from(`${context}|layer=chacha20-poly1305`));
  const ciphertext = Buffer.concat([outer.update(innerCt), outer.final()]);
  return {
    nonce: Buffer.concat([gcmNonce, chachaNonce]),
    tag: Buffer.concat([innerTag, outer.getAuthTag()]),
    ciphertext,
  };
}

/** Verifies both tags. Any wrong key, wrong context, or bit flip throws. */
export function openV2(orgKey: Uint8Array, orgId: string, context: string, sealed: SealedV2): Buffer {
  if (sealed.nonce.length !== V2_NONCE_BYTES || sealed.tag.length !== V2_TAG_BYTES) throw new Error("Invalid encryption envelope");
  const keys = subKeys(orgKey, orgId);
  const gcmNonce = sealed.nonce.subarray(0, GCM_NONCE);
  const chachaNonce = sealed.nonce.subarray(GCM_NONCE);
  const innerTag = sealed.tag.subarray(0, GCM_TAG);
  const outerTag = sealed.tag.subarray(GCM_TAG);
  const outer = createDecipheriv("chacha20-poly1305", keys.chacha, chachaNonce, { authTagLength: CHACHA_TAG });
  outer.setAAD(Buffer.from(`${context}|layer=chacha20-poly1305`));
  outer.setAuthTag(outerTag);
  const innerCt = Buffer.concat([outer.update(sealed.ciphertext), outer.final()]);
  const inner = createDecipheriv("aes-256-gcm", keys.gcm, gcmNonce, { authTagLength: GCM_TAG });
  inner.setAAD(Buffer.from(`${context}|layer=aes-256-gcm`));
  inner.setAuthTag(innerTag);
  return Buffer.concat([inner.update(innerCt), inner.final()]);
}

/** Legacy v1 open (AES-256-GCM only). Used only to read old snapshots. */
export function openV1(key32: Uint8Array, context: string, nonce: Uint8Array, tag: Uint8Array, ciphertext: Uint8Array): Buffer {
  if (key32.byteLength !== LEGACY_V1_KEY_BYTES || nonce.byteLength !== GCM_NONCE || tag.byteLength !== GCM_TAG) throw new Error("Invalid encryption envelope");
  const decipher = createDecipheriv("aes-256-gcm", key32, nonce);
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** Legacy v1 seal. Test fixtures only: production code never writes v1. */
export function sealV1ForTests(key32: Uint8Array, context: string, plaintext: string): { nonce: Buffer; tag: Buffer; ciphertext: Buffer } {
  const nonce = randomBytes(GCM_NONCE);
  const cipher = createCipheriv("aes-256-gcm", key32, nonce);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { nonce, tag: cipher.getAuthTag(), ciphertext };
}

/** SHA-512 digest, used for snapshot revisions and content integrity in new code. */
export const sha512Hex = (data: string | Uint8Array) => createHash("sha512").update(data).digest("hex");
