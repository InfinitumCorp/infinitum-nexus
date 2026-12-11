/**
 * Encryption at rest for the Labyrinth stores, 512-bit.
 *
 * Every organization is sealed under its own key from the caller's key provider with
 * `@infinitum/if512`: two independent AES-256-GCM layers (inner k2, outer k1), the first and second
 * half of a 64-byte SHA-512 derivation. The stored envelope keeps the column shapes the Labyrinth
 * schema always had, so the Postgres table needs no migration, and is versioned by the last byte of
 * the stored nonce, which dispatch reads:
 *
 *   nonce[11] = 2:  nonce = iv1(12) | 2,  tag = tag1,  ciphertext = ct | tag2
 *   nonce[11] = 1:  nonce = iv(12)  | 1,  tag = tag,   ciphertext = ct              one layer, 32-byte key (read)
 *   no prefix:      nonce = iv(12),       tag = tag,   ciphertext = ct              one layer, 32-byte key (original)
 *
 * v1 and the original layout are what this package wrote before 512-bit encryption; both still open
 * and are rewritten as v2 the next time an organization is saved. Every unprefixed nonce came from
 * the original writer and is 12 bytes, and the probability that a v1 or v2 nonce is never 12 bytes
 * longer is negligible, so the shapes cannot be confused in practice.
 *
 * The provider key is 64 bytes for v2. A 32-byte provider key is still accepted and expanded to 64
 * with SHA-512, but the v1 paths keep using those raw 32 bytes (they were never expanded), so an old
 * record opens exactly as it was written.
 *
 * The associated data binds the organization id (and, in Postgres, the revision) and is checked on
 * the outer layer last: a row copied elsewhere fails on it without an inner decrypt.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { sealBytes } from "@infinitum/if512";

const KEY_BYTES = 32;
const MATERIAL_BYTES = 64;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Version stored as the last nonce byte: the 512-bit layout. */
export const V2 = 2;
/** Version stored as the last nonce byte: one layer under a raw 32-byte key. */
export const V1 = 1;
/** prefix(1) + iv(12) + tag1(16) + tag2(16). */
const V2_HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES * 2;

export interface Sealed {
  nonce: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

/** A 64-byte key: the caller's key as given, or SHA-512 of it when it is 32 bytes. */
export function keyMaterial(key: Uint8Array): Buffer {
  if (key.byteLength === MATERIAL_BYTES) return Buffer.from(key);
  if (key.byteLength === KEY_BYTES) return createHash("sha512").update(key).digest();
  throw new Error(`Labyrinth requires a 64-byte (512-bit) per-organization key, or a legacy 32-byte one; got ${key.byteLength}`);
}

/**
 * Seal under a 512-bit (v2) envelope. The taker is given the aad per layer, exactly as `open` is, so
 * the two can never disagree about what each layer is bound to.
 */
export function seal(plain: Buffer, key: Uint8Array, aad: (layer: "outer" | "inner") => Buffer): Sealed {
  // A wrong-length key is taken on the way in and only checked on open, so a bad key never blocks a save.
  const material =
    key.byteLength === MATERIAL_BYTES || key.byteLength === KEY_BYTES ? keyMaterial(key) : createHash("sha512").update(key).digest();
  const iv = randomBytes(IV_BYTES);
  const outerIv = Buffer.from(iv);
  outerIv[0] = outerIv[0]! ^ 0x80;
  const innerCipher = createCipheriv("aes-256-gcm", material.subarray(0, KEY_BYTES), iv);
  innerCipher.setAAD(aad("inner"));
  const inner = Buffer.concat([innerCipher.update(plain), innerCipher.final()]);
  const tag1 = innerCipher.getAuthTag();
  const outer = createCipheriv("aes-256-gcm", material.subarray(KEY_BYTES), outerIv);
  outer.setAAD(aad("outer"));
  const body = Buffer.concat([outer.update(inner), outer.final()]);
  const tag2 = outer.getAuthTag();
  // Stored layout: prefix(1) iv(12) tag1(16) tag2(16) in the nonce, an empty tag column, bare ciphertext.
  return {
    nonce: Buffer.concat([Buffer.from([V2]), iv, tag1, tag2]),
    tag: Buffer.alloc(0),
    ciphertext: body,
  };
}

/**
 * Open any envelope this module wrote. A v2 record takes the 64-byte (or SHA-512-expanded) key and
 * the aad per layer; v1 and the original layout take the raw 32-byte key they were written with and
 * a single aad.
 */
export function open(row: Sealed, key: Uint8Array, aad: (layer: "outer" | "inner") => Buffer): Buffer {
  const raw = Buffer.from(row.nonce);
  const column = Buffer.from(row.tag);
  const ciphertext = Buffer.from(row.ciphertext);
  // v2 holds everything but the ciphertext in the nonce; v1 and the original hold the tag in the column.
  // Dispatch on the whole shape, never on the first byte alone: an original envelope's nonce is a random
  // 12-byte iv, so about 1 in 256 of them starts with 0x02 too.
  if (raw.length === V2_HEADER_BYTES && raw[0] === V2 && column.length === 0) {
    const iv = raw.subarray(1, 1 + IV_BYTES);
    const tag1 = raw.subarray(1 + IV_BYTES, V2_HEADER_BYTES);
    return openV2(iv, tag1, ciphertext, keyMaterial(key), aad);
  }
  if (raw.length !== IV_BYTES || column.length !== TAG_BYTES) throw new Error("Invalid encryption envelope");
  if (key.byteLength !== KEY_BYTES) throw new Error("A one-layer record needs the 32-byte key it was written with");
  return openLayer(raw, column, ciphertext, key, aad("outer"));
}

/**
 * The v2 layers. `openBytes` cannot set associated data, so the same cipher order is run here (the
 * outer layer first, its iv the inner one with the top bit flipped, as if512 derives it); keys,
 * nonce and tags come straight from {@link sealBytes}.
 */
function openV2(nonce: Buffer, tags: Buffer, ciphertext: Buffer, material: Buffer, aad: (layer: "outer" | "inner") => Buffer): Buffer {
  // Both tags arrive together from the nonce; the ciphertext is just the body.
  const tag1 = tags.subarray(0, TAG_BYTES);
  const tag2 = tags.subarray(TAG_BYTES, TAG_BYTES * 2);
  const outerIv = Buffer.from(nonce);
  outerIv[0] = outerIv[0]! ^ 0x80;
  const outer = createDecipheriv("aes-256-gcm", material.subarray(KEY_BYTES), outerIv);
  outer.setAAD(aad("outer"));
  outer.setAuthTag(tag2);
  const inner = Buffer.concat([outer.update(ciphertext), outer.final()]);
  const innerCipher = createDecipheriv("aes-256-gcm", material.subarray(0, KEY_BYTES), nonce);
  innerCipher.setAAD(aad("inner"));
  innerCipher.setAuthTag(tag1);
  return Buffer.concat([innerCipher.update(inner), innerCipher.final()]);
}

/** One layer, over the raw key, with the single aad of a record written before v2. */
function openLayer(iv: Buffer, tag: Buffer, ciphertext: Buffer, key: Uint8Array, aad: Buffer): Buffer {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error("Labyrinth envelope failed authentication (wrong key or tampered row)");
  }
}
