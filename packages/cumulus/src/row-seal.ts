import { appendFileSync } from "node:fs";
/**
 * Row payloads sealed with 512-bit keys (the relational rows of rows.ts and remote-rows.ts).
 *
 * A row is encrypted under its **own** key, derived from the suite's master key plus the row's id (and
 * alias, for a message), so two rows never share a key and each one is bound to where it lives. What
 * is sealed is the row's JSON: the wallet, quota and message columns above it stay queryable, while
 * addresses, balances and mail content do not (only the owning CID is left in the clear).
 *
 * The key material is 512 bits: a 64-byte master key is used as it is, a 32-byte one (every existing
 * deployment) is first expanded with SHA-512, so nothing writes a 32-byte key any more. The two AES-256
 * layers, their order and the two tags come from @infinitum/if512 (`sealBytes`/`openBytes`).
 *
 * Envelope, base64, magic `IF512` first and version 2:
 *
 *   v2: magic(5) ver(2) salt(16) iv(12) tag1(16) tag2(16) ct     (the same layout as sealText)
 *   v1: magic(5) ver(1) salt(8) iv(12) tag(16) ct                (read only)
 *
 * Rows written before this carry no magic, so they are plaintext JSON and are returned as they are;
 * they are sealed on their next write. A record that starts with the magic but can't be opened (another
 * master key) fails loudly instead of being read as plaintext.
 */
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { openBytes, sealBytes } from "@infinitum/if512";

const MAGIC = Buffer.from("IF512", "ascii");
const VERSION = 2;
const LEGACY_VERSION = 1;
const SALT_BYTES = 16;
const LEGACY_SALT_BYTES = 8;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const MASTER_BYTES = 64;
/** Mixed into every derivation, so a row key never doubles as a key used elsewhere. */
const PURPOSE = "infinitum/cumulus/row";

/** True when `value` is a sealed row: the `IF512` text itself, or its base64 (both are written). */
export function isSealedRow(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value.startsWith(MAGIC.toString("ascii"))) return true;
  return Buffer.from(value.slice(0, 12), "base64").subarray(0, MAGIC.length).toString("ascii") === MAGIC.toString("ascii");
}

/**
 * The master key as 512 bits. A 64-byte key is used as it is; a 32-byte (or any older, shorter) key is
 * expanded with SHA-512, which keeps existing deployments working.
 */
export function masterMaterial(masterKey: Buffer): Buffer {
  if (masterKey.length === 0) throw new Error("the master key is empty");
  return masterKey.length === MASTER_BYTES ? Buffer.from(masterKey) : createHash("sha512").update(masterKey).digest();
}

/** The 512-bit key of one row, from the master key and the row's coordinates. */
export function rowMaterial(masterKey: Buffer, purpose: string): Buffer {
  return createHash("sha512").update(PURPOSE).update("\0").update(purpose).update("\0").update(masterMaterial(masterKey)).digest();
}

function layerKeys(material: Buffer, salt: Buffer): { k1: Buffer; k2: Buffer } {
  if (material.length !== MASTER_BYTES) throw new Error(`needs ${MASTER_BYTES} bytes of key material`);
  const derived = createHash("sha512").update(PURPOSE).update("\0").update(salt).update(material).digest();
  return { k1: derived.subarray(0, KEY_BYTES), k2: derived.subarray(KEY_BYTES) };
}

/** Seal one row's JSON under `material`. A fresh salt each time, so equal rows still differ. */
export function sealRow(value: unknown, material: Buffer): string {
  const salt = randomBytes(SALT_BYTES);
  const { k1, k2 } = layerKeys(material, salt);
  const sealed = sealBytes(Buffer.from(JSON.stringify(value), "utf8"), k1, k2);
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, sealed]).toString("base64");
}

/** Open {@link sealRow}. Plaintext rows (no magic) come back as they are. */
export function openRow<T>(value: unknown, material: Buffer, what: string): T {
  if (typeof value !== "string" || !isSealedRow(value)) return value as T;
  if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `OR head=${JSON.stringify((value as string).slice(0, 8))}\n`);
  // Both forms are written: the raw `IF512` text and its base64.
  const raw = value.startsWith(MAGIC.toString("ascii")) ? Buffer.from(value, "latin1") : Buffer.from(value, "base64");
  if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `ORV version=${raw[5]} len=${raw.length}\n`);
  const version = raw[5];
  if (version === VERSION) {
    const salt = raw.subarray(6, 6 + SALT_BYTES);
    const { k1, k2 } = layerKeys(material, salt);
    try {
      const openedJson = openBytes(raw.subarray(6 + SALT_BYTES), k1, k2).toString("utf8");
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `ORJSON ${openedJson.slice(0, 60)}\n`);
      return JSON.parse(openedJson) as T;
    } catch {
      throw new Error(`${what} couldn't be opened: altered, or sealed with another master key`);
    }
  }
  if (version === LEGACY_VERSION) return JSON.parse(openLegacy(raw.subarray(6), material).toString("utf8")) as T;
  throw new Error(`${what} has an unknown format version ${version}`);
}

/**
 * The v1 layout, which this row store never wrote but the shared format carries: one AES-256-GCM key
 * from sha256, a stored iv and tag. Kept so such rows still open.
 */
function openLegacy(body: Buffer, material: Buffer): Buffer {
  if (body.length < LEGACY_SALT_BYTES + IV_BYTES + TAG_BYTES) throw new Error("legacy row is truncated");
  void body.subarray(0, LEGACY_SALT_BYTES); // the v1 salt fed a derivation this store doesn't have
  const { decrypt } = createKeyFromMaterial(material);
  const iv = body.subarray(LEGACY_SALT_BYTES, LEGACY_SALT_BYTES + IV_BYTES);
  const tag = body.subarray(LEGACY_SALT_BYTES + IV_BYTES, LEGACY_SALT_BYTES + IV_BYTES + TAG_BYTES);
  return decrypt(body.subarray(LEGACY_SALT_BYTES + IV_BYTES + TAG_BYTES), iv, tag);
}

/** sha256(material) as the single v1 key, and the one-shot decrypt it needs. */
function createKeyFromMaterial(material: Buffer) {
  const key = createHash("sha256").update(material).digest();
  return {
    decrypt(ciphertext: Buffer, iv: Buffer, tag: Buffer): Buffer {
      const d = createDecipheriv("aes-256-gcm", key, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ciphertext), d.final()]);
    },
  };
}
