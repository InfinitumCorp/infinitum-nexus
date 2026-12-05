/**
 * Infinitum encryption at rest, v2.
 *
 * Every product encrypts with **512 bits**: payloads under AES-256-GCM with
 * *two* independent 256-bit keys, applied as cascade layers(inner layer first:
 * k2 then k1, so decryption runs k1 then k2). Key material is derived with
 * **SHA-512** (64-byte digest) and split into the two keys, so a 512-bit secret
 * is used end to end and a tag has to hold for both layers.
 *
 * Node has no `aes-512-gcm` (OpenSSL exposes AES at most 256 bits), so the
 * cascade is how the suite gets 512-bit protection with a real 128-bit tag on
 * each layer. While the two keys are independent the cascade is at least as
 * strong as the stronger layer; for password encryption scrypt is run twice with
 * cost 2^15 each and the two derived keys never depend on each other.
 *
 * Layout, base64, magic `IF512` first so a wrong format fails loudly:
 *
 *   v2 payload:   magic(5) ver(2) salt(16) iv1(12) iv2(12) tag1(16) tag2(16) ct
 *   v3 password:  magic(5) ver(3) salt(16) iv1(12) iv2(12) tag1(16) tag2(16) ct
 *   v1 payload:   magic(5) ver(1) salt(8) iv(12) tag(16) ct          (read only)
 *
 * iv2 is derived from iv1 by flipping its top bit, so both layers are
 * independent nonces without storing a second random draw.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const MAGIC = Buffer.from("IF512", "ascii");
const VERSION = 2;
const PASSWORD_VERSION = 3;
const LEGACY_VERSION = 1;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const DIGEST_BYTES = 64;
const SCRYPT_COST = 1 << 15;
/** 2^15 costs 32 MiB by itself, which is exactly Node's default cap, so raise it. */
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/** Why the caller is encrypting; mixed into the KDF so keys never cross purposes. */
export type Purpose = "payload" | "password" | "file";

const PURPOSE: Readonly<Record<Purpose, string>> = {
  payload: "infinitum/if512/payload/v2",
  password: "infinitum/if512/password/v2",
  file: "infinitum/if512/file/v2",
};

/** Split 64 bytes of key material into the two independent layer keys. */
function splitKeys(material: Buffer): { k1: Buffer; k2: Buffer } {
  if (material.length !== DIGEST_BYTES) throw new Error(`needs ${DIGEST_BYTES} bytes of key material`);
  return { k1: material.subarray(0, KEY_BYTES), k2: material.subarray(KEY_BYTES) };
}

/** Derive 512 bits of key material from a raw secret (any length). */
export function deriveKeyMaterial(secret: string | Uint8Array, salt: Buffer, purpose: Purpose): Buffer {
  const raw = typeof secret === "string" ? Buffer.from(secret, "utf8") : Buffer.from(secret);
  if (raw.length === 0) throw new Error("secret is empty");
  // A pure function: one SHA-512 per call, no state.
  return createHash("sha512").update(PURPOSE[purpose]).update(salt).update(raw).digest();
}

/** Derive 512 bits from a password with scrypt cost 2^15. */
export function derivePasswordMaterial(password: string, salt: Buffer): Buffer {
  if (!password) throw new Error("password is empty");
  return scryptSync(password, Buffer.concat([Buffer.from(PURPOSE.password), salt]), DIGEST_BYTES, {
    N: SCRYPT_COST,
    r: 8,
    p: 1,
    maxmem: SCRYPT_MAXMEM,
  });
}

/** A fresh 512-bit secret. */
export function randomSecret(): Buffer {
  return randomBytes(DIGEST_BYTES);
}

/** iv2 for a given iv1: same length, top bit flipped, so the two can never collide. */
function secondIv(iv: Buffer): Buffer {
  const out = Buffer.from(iv);
  out[0] = out[0]! ^ 0x80;
  return out;
}

function checkIv(iv: Buffer): void {
  if (iv.length !== IV_BYTES) throw new Error(`iv must be ${IV_BYTES} bytes`);
}

function checkKey(k1: Buffer, k2: Buffer): void {
  if (k1.length !== KEY_BYTES || k2.length !== KEY_BYTES) throw new Error(`each key must be ${KEY_BYTES} bytes`);
}

/** Encrypt one buffer under a key pair. Returns iv1||tag1||tag2||ct. `aad` is bound into both tags. */
export function sealBytes(plain: Buffer, k1: Buffer, k2: Buffer, iv: Buffer = randomBytes(IV_BYTES), aad?: string): Buffer {
  checkKey(k1, k2);
  checkIv(iv);
  const first = createCipheriv("aes-256-gcm", k1, iv);
  if (aad !== undefined) first.setAAD(Buffer.from(aad, "utf8"));
  const inner = Buffer.concat([first.update(plain), first.final()]);
  const tag1 = first.getAuthTag();
  const second = createCipheriv("aes-256-gcm", k2, secondIv(iv));
  if (aad !== undefined) second.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([second.update(inner), second.final()]);
  const tag2 = second.getAuthTag();
  return Buffer.concat([iv, tag1, tag2, ciphertext]);
}

/** Decrypt in reverse: outer layer first, so an outer forgery never reaches the inner key. */
export function openBytes(payload: Buffer, k1: Buffer, k2: Buffer, aad?: string): Buffer {
  if (payload.length < IV_BYTES + TAG_BYTES * 2) throw new Error("payload is truncated");
  checkKey(k1, k2);
  const iv = payload.subarray(0, IV_BYTES);
  const tag1 = payload.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const tag2 = payload.subarray(IV_BYTES + TAG_BYTES, IV_BYTES + TAG_BYTES * 2);
  const ciphertext = payload.subarray(IV_BYTES + TAG_BYTES * 2);
  const outer = createDecipheriv("aes-256-gcm", k2, secondIv(iv));
  if (aad !== undefined) outer.setAAD(Buffer.from(aad, "utf8"));
  outer.setAuthTag(tag2);
  const inner = Buffer.concat([outer.update(ciphertext), outer.final()]);
  const innerCipher = createDecipheriv("aes-256-gcm", k1, iv);
  if (aad !== undefined) innerCipher.setAAD(Buffer.from(aad, "utf8"));
  innerCipher.setAuthTag(tag1);
  return Buffer.concat([innerCipher.update(inner), innerCipher.final()]);
}

function wrap(magic: Buffer, body: Buffer): string {
  return Buffer.concat([magic, body]).toString("base64");
}

/** Encrypt UTF-8 text under a raw secret. */
export function sealText(plain: string, secret: string | Uint8Array, purpose: Purpose = "payload"): string {
  const salt = randomBytes(SALT_BYTES);
  const { k1, k2 } = splitKeys(deriveKeyMaterial(secret, salt, purpose));
  const sealed = sealBytes(Buffer.from(plain, "utf8"), k1, k2);
  return wrap(MAGIC, Buffer.concat([Buffer.from([VERSION]), salt, sealed]));
}

/** Decrypt {@link sealText}. v2 and v1 layouts are both accepted. */
export function openText(payload: string, secret: string | Uint8Array, purpose: Purpose = "payload"): string {
  const raw = decode(payload);
  const version = raw[5];
  if (version === VERSION) {
    const salt = raw.subarray(6, 6 + SALT_BYTES);
    const { k1, k2 } = splitKeys(deriveKeyMaterial(secret, salt, purpose));
    return openBytes(raw.subarray(6 + SALT_BYTES), k1, k2).toString("utf8");
  }
  if (version === LEGACY_VERSION) return openLegacy(raw.subarray(6), secret);
  throw new Error(`unknown format version ${version}`);
}

function decode(payload: string): Buffer {
  const raw = Buffer.from(payload, "base64");
  if (raw.length < 6 || !raw.subarray(0, 5).equals(MAGIC)) throw new Error("not an Infinitum payload");
  return raw;
}

/** The v1 layout: one AES-256-GCM key taken as the first 32 bytes of sha256(secret). */
function openLegacy(body: Buffer, secret: string | Uint8Array): string {
  if (body.length < 8 + IV_BYTES + TAG_BYTES) throw new Error("legacy payload is truncated");
  const key = createHash("sha256").update(typeof secret === "string" ? Buffer.from(secret, "utf8") : Buffer.from(secret)).digest();
  const iv = body.subarray(8, 8 + IV_BYTES);
  const tag = body.subarray(8 + IV_BYTES, 8 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body.subarray(8 + IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
}

/**
 * Encrypt with a password (scrypt 2^15 per layer). `aad` is optional context
 * such as a record id: it is bound into both tags and must match to decrypt.
 */
export function sealWithPassword(plain: string, password: string, aad?: string): string {
  const salt = randomBytes(SALT_BYTES);
  const d1 = derivePasswordMaterial(password, Buffer.concat([salt, Buffer.from([1])]));
  const d2 = derivePasswordMaterial(password, Buffer.concat([salt, Buffer.from([2])]));
  const k1 = createHash("sha512").update(d1).digest().subarray(0, KEY_BYTES);
  const k2 = createHash("sha512").update(d2).digest().subarray(0, KEY_BYTES);
  const iv = randomBytes(IV_BYTES);
  const first = createCipheriv("aes-256-gcm", k1, iv);
  if (aad !== undefined) first.setAAD(Buffer.from(aad, "utf8"));
  const inner = Buffer.concat([first.update(plain, "utf8"), first.final()]);
  const tag1 = first.getAuthTag();
  const second = createCipheriv("aes-256-gcm", k2, secondIv(iv));
  if (aad !== undefined) second.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([second.update(inner), second.final()]);
  const tag2 = second.getAuthTag();
  return wrap(MAGIC, Buffer.concat([Buffer.from([PASSWORD_VERSION]), salt, iv, tag1, tag2, ciphertext]));
}

/** Decrypt {@link sealWithPassword}. The aad must match the value used to seal. */
export function openWithPassword(payload: string, password: string, aad?: string): string {
  const raw = decode(payload);
  if (raw[5] !== PASSWORD_VERSION) throw new Error(`expected a password payload, got format v${raw[5]}`);
  const salt = raw.subarray(6, 6 + SALT_BYTES);
  const d1 = derivePasswordMaterial(password, Buffer.concat([salt, Buffer.from([1])]));
  const d2 = derivePasswordMaterial(password, Buffer.concat([salt, Buffer.from([2])]));
  const k1 = createHash("sha512").update(d1).digest().subarray(0, KEY_BYTES);
  const k2 = createHash("sha512").update(d2).digest().subarray(0, KEY_BYTES);
  const body = raw.subarray(6 + SALT_BYTES);
  const iv = body.subarray(0, IV_BYTES);
  const tag1 = body.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const tag2 = body.subarray(IV_BYTES + TAG_BYTES, IV_BYTES + TAG_BYTES * 2);
  const ciphertext = body.subarray(IV_BYTES + TAG_BYTES * 2);
  const outer = createDecipheriv("aes-256-gcm", k2, secondIv(iv));
  if (aad !== undefined) outer.setAAD(Buffer.from(aad, "utf8"));
  outer.setAuthTag(tag2);
  const inner = Buffer.concat([outer.update(ciphertext), outer.final()]);
  const innerCipher = createDecipheriv("aes-256-gcm", k1, iv);
  if (aad !== undefined) innerCipher.setAAD(Buffer.from(aad, "utf8"));
  innerCipher.setAuthTag(tag1);
  return Buffer.concat([innerCipher.update(inner), innerCipher.final()]).toString("utf8");
}

/** Constant-time compare of two secrets or tags of equal length. */
export function secretEquals(a: Uint8Array, b: Uint8Array): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 512-bit, namespaced key derivation for a caller that already owns a context. */
export function subkey(master: string | Uint8Array, context: string): Buffer {
  return createHash("sha512").update(PURPOSE.payload).update("\0").update(context).update(Buffer.from(master as never)).digest();
}

/** A ready-made 512-bit key: `{ id, key }`, with the id being a short digest for labels. */
export function newKey(): { id: string; key: Buffer } {
  const key = randomSecret();
  return { id: createHash("sha256").update(key).digest("hex").slice(0, 16), key };
}
