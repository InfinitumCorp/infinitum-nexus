/**
 * FABRIC AEAD.
 *
 * 512-bit encryption: keys are 64 bytes (512 bits) and every payload is sealed
 * as two independent AES-256-GCM layers through `@infinitum/if512`, so a tag has
 * to hold for both layers. Keys are still exchanged as base64 strings.
 *
 * Payload layouts are base64 and start with a fixed magic, so a wrong format
 * fails loudly instead of being mistaken for another one:
 *
 *   raw key:  (if512 payload) magic `IF512` ver(2) salt(16) iv1(12) iv2(12) tag1(16) tag2(16) ct
 *   raw key, legacy:          magic `IF512` ver(3) iv(12) tag(16) ct   (32-byte keys, read and written)
 *   password: (if512 payload) magic `IF512` ver(3) salt(16) iv1(12) iv2(12) tag1(16) tag2(16) ct
 *   password, pre-512:        salt(16) iv(12) tag(16) ct   (one AES-256-GCM key, read only)
 *
 * Anything written before the 512-bit change still opens. A password payload without
 * the magic is read with the old single-layer scrypt layout, and a 32-byte key keeps
 * its old single-layer layout so stored and new ciphertext for it are unambiguous.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { openBytes, openWithPassword, sealBytes, sealWithPassword } from "@infinitum/if512";

const ALGO = "aes-256-gcm";
const MAGIC = "IF512";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** 64 bytes (512 bits): two independent AES-256 keys, k1 = first half, k2 = second half. */
const KEY_BYTES = 64;
const LAYER_KEY_BYTES = 32;

/** A fresh 512-bit key. Keys travel as base64 strings. */
export function randomKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/**
 * Encrypt with a raw 64-byte key.
 * The optional AAD is bound into both tags.
 */
export function seal(plaintext: string, key: Uint8Array, aad?: string): string {
  const keys = rawKey(key);
  const { k1, k2, legacy } = keys;
  if (legacy) return wrap(Buffer.concat([Buffer.from([3]), legacySeal(plaintext, k1, aad)]));
  if (aad === undefined || aad === "") return wrap(Buffer.concat([Buffer.from([2]), sealBytes(Buffer.from(plaintext, "utf8"), k1, k2)]));
  // sealBytes keeps no AAD, so the layers are run here with the AAD bound into both tags.
  const iv = randomBytes(IV_BYTES);
  const first = createCipheriv(ALGO, k1, iv);
  first.setAAD(Buffer.from(aad, "utf8"));
  const inner = Buffer.concat([first.update(plaintext, "utf8"), first.final()]);
  const tag1 = first.getAuthTag();
  const second = createCipheriv(ALGO, k2, secondIv(iv));
  second.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([second.update(inner), second.final()]);
  const tag2 = second.getAuthTag();
  return wrap(Buffer.concat([Buffer.from([2]), iv, tag1, tag2, ciphertext]));
}

/** Decrypt a payload from {@link seal}. The AAD must match the value used to seal. */
export function open(payload: string, key: Uint8Array, aad?: string): string {
  const keys = rawKey(key);
  const raw = Buffer.from(payload, "base64");
  const magic = raw.subarray(0, 5).toString("ascii") === MAGIC;
  if (magic && raw[5] === 2) {
    // No AAD at all is a plain if512 payload; an empty AAD is the AAD-bound form above.
    if (aad === undefined) return openBytes(raw.subarray(6), keys.k1, keys.k2).toString("utf8");
    return openWithAad(raw.subarray(6), keys.k1, keys.k2, aad);
  }
  // Pre-512 payload: iv(12) tag(16) ct, one AES-256-GCM layer, AAD still required.
  const body = magic && raw[5] === 3 ? raw.subarray(6) : raw;
  if (body.length < IV_BYTES + TAG_BYTES) throw new Error("FABRIC payload is truncated");
  return legacyOpen(body, keys.k1, aad);
}

/** iv2 for iv1: same length, top bit flipped, so the two nonces can never collide. */
function secondIv(iv: Buffer): Buffer {
  const out = Buffer.from(iv);
  out[0] = out[0]! ^ 0x80;
  return out;
}

/** {@link openBytes} with the AAD bound into both tags; the layer tags are checked outer first. */
function openWithAad(body: Buffer, k1: Buffer, k2: Buffer, aad: string): string {
  if (body.length < IV_BYTES + TAG_BYTES * 2) throw new Error("FABRIC payload is truncated");
  const iv = body.subarray(0, IV_BYTES);
  const tag1 = body.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const tag2 = body.subarray(IV_BYTES + TAG_BYTES, IV_BYTES + TAG_BYTES * 2);
  const outer = createDecipheriv(ALGO, k2, secondIv(iv));
  outer.setAAD(Buffer.from(aad, "utf8"));
  outer.setAuthTag(tag2);
  const inner = Buffer.concat([outer.update(body.subarray(IV_BYTES + TAG_BYTES * 2)), outer.final()]);
  const innerCipher = createDecipheriv(ALGO, k1, iv);
  innerCipher.setAAD(Buffer.from(aad, "utf8"));
  innerCipher.setAuthTag(tag1);
  return Buffer.concat([innerCipher.update(inner), innerCipher.final()]).toString("utf8");
}

/**
 * The two layer keys for a 64-byte key. A 32-byte key from before the 512-bit
 * change keeps working: it is stretched with SHA-512, but both its ciphertext and
 * its future ciphertext use the single-layer `legacy` layout, so `k1` stays exactly
 * the old key and nothing written for it ever has to guess.
 */
function rawKey(key: Uint8Array): { k1: Buffer; k2: Buffer; legacy: boolean } {
  const raw = Buffer.from(key);
  if (raw.length === KEY_BYTES) {
    return { k1: raw.subarray(0, LAYER_KEY_BYTES), k2: raw.subarray(LAYER_KEY_BYTES), legacy: false };
  }
  if (raw.length === LAYER_KEY_BYTES) {
    const stretched = createHash("sha512").update(raw).digest();
    return { k1: raw, k2: stretched.subarray(LAYER_KEY_BYTES), legacy: true };
  }
  throw new Error(`FABRIC key must be ${KEY_BYTES} bytes (512-bit, from randomKey()); got ${raw.length}`);
}

/** One AES-256-GCM layer, base64(iv || tag || ct). Used for 32-byte keys. */
function legacySeal(plaintext: string, key: Buffer, aad?: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv);
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, "utf8"));
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]);
}

function legacyOpen(body: Buffer, key: Buffer, aad?: string): string {
  const decipher = createDecipheriv(ALGO, key, body.subarray(0, IV_BYTES));
  decipher.setAuthTag(body.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, "utf8"));
  return Buffer.concat([decipher.update(body.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
}

function wrap(body: Buffer): string {
  return Buffer.concat([Buffer.from(MAGIC, "ascii"), body]).toString("base64");
}

/** Whether a payload uses the current 512-bit password format. */
export function isCurrentFormat(payload: string): boolean {
  const raw = Buffer.from(payload, "base64");
  return raw.subarray(0, 5).toString("ascii") === MAGIC && raw[5] === 3;
}

/**
 * Encrypt with a password: two scrypt (2^15) derivations, one per layer, both
 * tags bound to the optional AAD.
 */
export function encryptAead(plaintext: string, password: string, aad?: string): string {
  return sealWithPassword(plaintext, password, aad);
}

/**
 * Decrypt a payload from {@link encryptAead}. Password payloads written before the
 * 512-bit change have no magic and are still read with the old layout.
 */
export function decryptAead(payload: string, password: string, aad?: string): string {
  if (isCurrentFormat(payload)) return openWithPassword(payload, password, aad);
  const raw = Buffer.from(payload, "base64");
  if (raw.length < 16 + IV_BYTES + TAG_BYTES) throw new Error("FABRIC password payload is truncated");
  const salt = raw.subarray(0, 16);
  const key = scryptSync(password, salt, LAYER_KEY_BYTES);
  const decipher = createDecipheriv(ALGO, key, raw.subarray(16, 16 + IV_BYTES));
  decipher.setAuthTag(raw.subarray(16 + IV_BYTES, 16 + IV_BYTES + TAG_BYTES));
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, "utf8"));
  return Buffer.concat([decipher.update(raw.subarray(16 + IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
}
