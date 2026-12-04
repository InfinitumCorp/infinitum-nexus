import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Webhook delivery signatures (Labyrinth item 7).
 *
 * Header format: `t=<unix ms>,v1=<hex HMAC-SHA-512 over "<t>.<raw body>">`.
 * Each organization signs with its own secret (at least 32 bytes), so one
 * tenant's receiver can never accept another tenant's deliveries. Receivers must
 * verify against the raw body bytes they received, not a re-serialized copy.
 */

export const WEBHOOK_SIGNATURE_HEADER = "Labyrinth-Signature";
export const WEBHOOK_DEFAULT_TOLERANCE_MS = 5 * 60 * 1000;
const MIN_SECRET_BYTES = 32;

export type WebhookVerifyResult =
  | { ok: true }
  | { ok: false; reason: "malformed-header" | "stale-timestamp" | "future-timestamp" | "signature-mismatch" };

function secretBytes(secret: string | Uint8Array): Buffer {
  const bytes = typeof secret === "string" ? Buffer.from(secret, "utf8") : Buffer.from(secret);
  if (bytes.length < MIN_SECRET_BYTES) {
    throw new RangeError(`webhook secret must be at least ${MIN_SECRET_BYTES} bytes`);
  }
  return bytes;
}

function mac(secret: Buffer, timestampMs: number, body: string | Uint8Array): string {
  const hmac = createHmac("sha512", secret);
  hmac.update(`${timestampMs}.`, "utf8");
  hmac.update(typeof body === "string" ? Buffer.from(body, "utf8") : body);
  return hmac.digest("hex");
}

export function signWebhook(secret: string | Uint8Array, body: string | Uint8Array, timestampMs: number): string {
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) throw new RangeError("timestampMs must be a non-negative integer");
  return `t=${timestampMs},v1=${mac(secretBytes(secret), timestampMs, body)}`;
}

const HEADER_PATTERN = /^t=(\d{1,16}),v1=([0-9a-f]{128})$/;

export function verifyWebhook(
  secret: string | Uint8Array,
  body: string | Uint8Array,
  header: string,
  nowMs: number,
  toleranceMs: number = WEBHOOK_DEFAULT_TOLERANCE_MS,
): WebhookVerifyResult {
  const match = HEADER_PATTERN.exec(header);
  if (!match) return { ok: false, reason: "malformed-header" };
  const timestampMs = Number(match[1]);
  if (!Number.isSafeInteger(timestampMs)) return { ok: false, reason: "malformed-header" };
  if (timestampMs < nowMs - toleranceMs) return { ok: false, reason: "stale-timestamp" };
  if (timestampMs > nowMs + toleranceMs) return { ok: false, reason: "future-timestamp" };
  const expected = Buffer.from(mac(secretBytes(secret), timestampMs, body), "hex");
  const received = Buffer.from(match[2] as string, "hex");
  return timingSafeEqual(expected, received) ? { ok: true } : { ok: false, reason: "signature-mismatch" };
}
