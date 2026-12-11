/**
 * Sealing account secrets at rest (authenticator-app TOTP seeds), so a copy of the `cid` document or
 * of the cid_accounts table doesn't hand out everyone's second factor.
 *
 * 512-bit material under two AES-256-GCM layers (see `@infinitum/if512`): the caller's 64-byte master
 * key is split into an inner and an outer 256-bit key, both layers bind the account's CID as
 * associated data (the inner through the `if512` seal, the outer as a further AES-256-GCM tag of our
 * own, because `if512` binds no context itself), so a sealed value copied onto another account
 * doesn't open. Values written before a key was configured stay readable (no prefix) and are sealed
 * the next time they are used.
 *
 * Records are versioned by prefix and dispatch on it:
 *
 *   sealed:v2:<base64url(if512 sealBytes(...))>\0<base64url(iv|tag|ct)>   two layers, 512-bit master
 *   sealed:v1:<base64url(iv|tag|ct)>                                      one layer, 32-byte key (read)
 *
 * v1 is the format this box wrote before 512-bit encryption: one AES-256-GCM under the caller's raw
 * 32-byte key. Those records keep opening with that same material and are rewritten as v2 the next
 * time they are used (the service only keeps a sealed value as it is). The two paths never share key
 * material: v1 uses the master key itself, v2 the first/second halves of it.
 *
 * The master key may be 32 or 64 bytes. A 64-byte key is required to write v2; 32 bytes are accepted
 * so existing deployments (and `CID_SECRET_KEY`, and the derived value for FIRMAMENT_SIGNER_KEY) keep
 * working unchanged, with v1 records written until the key is widened to 64 bytes.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { openBytes, sealBytes } from "@infinitum/if512";

const PREFIX_V1 = "sealed:v1:";
const PREFIX = "sealed:v2:";

const MASTER_BYTES = 64;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface SecretBox {
  seal(plain: string, owner: string): string;
  open(stored: string, owner: string): string;
  /** True for a value written before sealing was on. */
  isPlain(stored: string): boolean;
}

const b64url = (b: Buffer) => b.toString("base64url");
const aad = (owner: string) => Buffer.from(owner, "utf8");

/** A record with neither version prefix: written before sealing was on. */
const isUnsealed = (stored: string) => !stored.startsWith(PREFIX) && !stored.startsWith(PREFIX_V1);

/** The two 256-bit layer keys of a 512-bit master key. */
function layerKeys(key: Buffer): { k1: Buffer; k2: Buffer } {
  return { k1: key.subarray(0, KEY_BYTES), k2: key.subarray(KEY_BYTES) };
}

/** One AES-256-GCM layer with the owner bound in. Returns iv|tag|ct. */
function sealLayer(plain: Buffer, key: Buffer, owner: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(aad(owner));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

/** The inverse of {@link sealLayer}. */
function openLayer(raw: Buffer, key: Buffer, owner: string): Buffer {
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
  d.setAAD(aad(owner));
  d.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([d.update(raw.subarray(IV_BYTES + TAG_BYTES)), d.final()]);
}

/**
 * The v2 body: the two-layer `if512` seal, then one AES-256-GCM layer under k1 that carries the owner
 * as associated data (`if512` binds no context of its own), each base64url and joined by `\0`.
 */
function sealV2(plain: Buffer, key: Buffer, owner: string): string {
  const { k1, k2 } = layerKeys(key);
  return `${sealBytes(plain, k1, k2).toString("base64")}\0${b64url(sealLayer(plain, k1, owner))}`;
}

/** The inverse of {@link sealV2}: the owner-bound layer first, so a copied record fails before the keys. */
function openV2(body: string, key: Buffer, owner: string): string {
  const parts = body.split("\0");
  const inner = parts[0];
  const outer = parts[1];
  if (!inner || !outer || parts.length !== 2) throw new Error("The sealed value is malformed");
  // Both layers have to hold: the owner-bound one, and the 512-bit pair.
  const { k1, k2 } = layerKeys(key);
  openLayer(Buffer.from(outer, "base64url"), k1, owner);
  return openBytes(Buffer.from(inner, "base64"), k1, k2).toString("utf8");
}

/**
 * A SecretBox over a master key: 64 bytes (512-bit, writes `sealed:v2:`), or 32 bytes (legacy, still
 * reads and writes `sealed:v1:`). Both are accepted by `open`, so a box can read the other's records
 * where the material allows it and throws where it does not.
 */
export function secretBox(key: Buffer): SecretBox {
  if (key.length !== MASTER_BYTES && key.length !== KEY_BYTES) {
    throw new Error("The CID secret key must be 32 bytes (legacy) or 64 bytes (512-bit)");
  }
  return {
    seal(plain, owner) {
      const bytes = Buffer.from(plain, "utf8");
      return key.length === MASTER_BYTES
        ? PREFIX + sealV2(bytes, key, owner)
        : PREFIX_V1 + b64url(sealLayer(bytes, key, owner));
    },
    open(stored, owner) {
      if (stored.startsWith(PREFIX)) {
        if (key.length !== MASTER_BYTES) throw new Error("A sealed:v2 record needs a 64-byte CID secret key");
        return openV2(stored.slice(PREFIX.length), key, owner);
      }
      if (stored.startsWith(PREFIX_V1)) {
        if (key.length === MASTER_BYTES) throw new Error("A sealed:v1 record needs a 32-byte CID secret key");
        return openLayer(Buffer.from(stored.slice(PREFIX_V1.length), "base64url"), key, owner).toString("utf8");
      }
      return stored;
    },
    isPlain: isUnsealed,
  };
}

/** Without a key: values are stored as they are, and a sealed value can't be read (it says so). */
export const noSecretBox: SecretBox = {
  seal: (plain) => plain,
  open(stored) {
    if (!isUnsealed(stored)) throw new Error("This account's secret is sealed and no CID secret key is configured");
    return stored;
  },
  isPlain: isUnsealed,
};

/** A 32-byte key for sealing CID secrets, derived from another master key (e.g. the Cumulus Tunnel key). */
export function deriveCidSecretKey(masterKey: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", masterKey, Buffer.alloc(0), "cumulus-id secret box v1", 32));
}

/**
 * The key hosted products seal with: CID_SECRET_KEY when set, else one derived (HKDF) from
 * FIRMAMENT_SIGNER_KEY, the ledger signing key every hosted product already holds as a secret, so
 * sealing needs no extra secret. Rotating the signing key without setting CID_SECRET_KEY to the old
 * derived value would make sealed seeds unreadable, so pin it first (see deriveCidSecretKey).
 */
export function cidSecretKeyForHost(env: Record<string, string | undefined> = process.env): Buffer | undefined {
  const explicit = cidSecretKeyFromEnv(env);
  if (explicit) return explicit;
  const signer = env.FIRMAMENT_SIGNER_KEY?.trim();
  return signer ? deriveCidSecretKey(Buffer.from(signer, "utf8")) : undefined;
}

/** CID_SECRET_KEY: 32 bytes (legacy) or 64 bytes (512-bit, writes sealed:v2), base64 or base64url. Undefined when unset. */
export function cidSecretKeyFromEnv(env: Record<string, string | undefined> = process.env): Buffer | undefined {
  const v = env.CID_SECRET_KEY?.trim();
  if (!v) return undefined;
  const key = Buffer.from(v, "base64");
  if (key.length !== MASTER_BYTES && key.length !== KEY_BYTES) {
    throw new Error("CID_SECRET_KEY must be 32 bytes (legacy) or 64 bytes (512-bit), base64-encoded");
  }
  return key;
}
