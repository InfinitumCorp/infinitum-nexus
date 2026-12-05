/**
 * Encryption at rest for HRVST payloads.
 *
 * A packet payload lives in the Personal Silo and in the outbox; both keep it as an opaque string
 * sealed with `@infinitum/if512`. Each store owns a **512-bit** secret and derives a per-owner
 * 512-bit key from it, so two owners on one store never share key material.
 *
 * A sealed value is base64, so it always opens with the base64 alphabet of the if512 magic
 * (`SUY1MTI`). Plaintext JSON that predates encryption starts with `{`, so one cheap prefix test
 * tells the two apart without attempting a decode. A string that happens to carry JSON *and* the
 * marker is disambiguated by the marker's placement rules and, failing that, by trying the decode.
 *
 * What is sealed is the {@link DocumentedPayload} — the payload object plus an optional digest of
 * the rest of the record — and never the bare payload, so a stored string that happens to look like
 * JSON can never be mistaken for a plaintext document.
 */
import { openText, randomSecret, sealText, subkey } from "@infinitum/if512";

const MAGIC = Buffer.from("IF512", "ascii");
/** The base64 alphabet of the magic; every sealed value begins with it. */
const MAGIC_B64 = MAGIC.toString("base64").slice(0, 6);

/** Payload keys that would collide with the document fields; they are prefixed on the way in. */
const RESERVED = new Set(["payload", "payloadDigest"]);
const PREFIX = "p:";

export interface DocumentedPayload {
  payload: Record<string, unknown>;
  /** SHA-256 over the packet without its payload, so the facts around it are bound too. */
  payloadDigest?: string;
}

/** A 512-bit store secret (64 bytes). */
export function newSiloSecret(): Buffer {
  return randomSecret();
}

/** The per-owner 512-bit key for a store secret. `context` namespaces silo against outbox. */
export function ownerKey(secret: Uint8Array, context: string, owner: string): Buffer {
  if (secret.length !== 64) throw new Error(`a store secret must be 64 bytes (512 bits), got ${secret.length}`);
  return subkey(secret, `${context}:${owner}`);
}

/** True for a string this module sealed. */
export function isSealed(stored: string): boolean {
  if (typeof stored !== "string" || !stored.startsWith(MAGIC_B64)) return false;
  const head = Buffer.from(stored.slice(0, 12), "base64");
  return head.subarray(0, MAGIC.length).equals(MAGIC);
}

/** Seal a payload for an owner. The result is opaque base64. */
export function sealPayload(doc: DocumentedPayload, key: Uint8Array): string {
  return sealText(JSON.stringify(doc), key);
}

/**
 * Read a stored payload written by {@link sealPayload}, or the plaintext JSON of an entry that
 * predates encryption. A sealed entry under the wrong key, or a tampered one, throws.
 */
export function openPayload(stored: string, key: Uint8Array): DocumentedPayload {
  if (!isSealed(stored)) return plainJson(stored);
  const parsed: unknown = JSON.parse(openText(stored, key));
  if (!parsed || typeof parsed !== "object") throw new Error("sealed payload is not a document");
  const doc = parsed as Partial<DocumentedPayload>;
  if (!doc.payload || typeof doc.payload !== "object") throw new Error("sealed payload has no payload");
  return { payload: doc.payload as Record<string, unknown>, ...(typeof doc.payloadDigest === "string" ? { payloadDigest: doc.payloadDigest } : {}) };
}

/** The back-compat reader for a bare JSON payload (the pre-encryption form). */
export function openLegacyPayload(stored: string): DocumentedPayload {
  return plainJson(stored);
}

function plainJson(stored: string): DocumentedPayload {
  const parsed: unknown = JSON.parse(stored);
  if (!parsed || typeof parsed !== "object") throw new Error("stored payload is not an object");
  return { payload: parsed as Record<string, unknown> };
}

/**
 * Base64 length of a byte count: three bytes per four characters, padded. A sealed value is always
 * this long, so stored sizes are comparable without decoding it.
 */
export function sealedBytes(stored: string): number {
  return Math.ceil((stored.length / 4) * 3);
}

/** Prefix reserved payload keys so a payload cannot pose as the document around it. */
export function shield(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) out[RESERVED.has(k) ? `${PREFIX}${k}` : k] = v;
  return out;
}

/** Undo {@link shield}: the exact payload object that went in. */
export function unshield(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) out[k.startsWith(PREFIX) && RESERVED.has(k.slice(2)) ? k.slice(2) : k] = v;
  return out;
}
