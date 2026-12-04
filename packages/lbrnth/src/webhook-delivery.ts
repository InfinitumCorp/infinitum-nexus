import { randomUUID } from "node:crypto";
import { signWebhook, WEBHOOK_SIGNATURE_HEADER } from "./webhooks.ts";

/**
 * Webhook delivery policy (Labyrinth item 7). Pure policy plus one delivery attempt:
 * - target URLs must be public HTTPS (no credentials, no IP literals in private or
 *   reserved ranges, no local-only host names), so a tenant cannot aim deliveries at
 *   the host network;
 * - bodies are signed with the organization's own secret (see webhooks.ts);
 * - redirects are never followed, responses are not read beyond a small cap, and
 *   each attempt has a timeout;
 * - only transient failures (network, 408, 429, 5xx) are retried, on a fixed backoff.
 */

export const WEBHOOK_EVENT_HEADER = "Labyrinth-Event";
export const WEBHOOK_DELIVERY_HEADER = "Labyrinth-Delivery";
export const WEBHOOK_MAX_PAYLOAD_BYTES = 256 * 1024;
export const WEBHOOK_MAX_URL_LENGTH = 2048;
export const WEBHOOK_ATTEMPT_TIMEOUT_MS = 10_000;
/** Delay before each retry: attempt 1 fails -> wait RETRY_DELAYS_MS[0], and so on. */
export const WEBHOOK_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 12 * 60 * 60_000] as const;
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_MS.length + 1;

export class WebhookPolicyError extends Error {
  constructor(message: string) { super(message); this.name = "WebhookPolicyError"; }
}

const LOCAL_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".lan", ".home.arpa"];

function ipv4Blocked(parts: number[]): boolean {
  const [a, b] = parts as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19));
}

/** Throws `WebhookPolicyError` unless the URL is a public HTTPS endpoint on the default port. */
export function assertWebhookUrl(raw: string): URL {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > WEBHOOK_MAX_URL_LENGTH) throw new WebhookPolicyError("Webhook URL is missing or too long");
  let url: URL;
  try { url = new URL(raw); } catch { throw new WebhookPolicyError("Webhook URL is not a valid URL"); }
  if (url.protocol !== "https:") throw new WebhookPolicyError("Webhook URL must use https");
  if (url.username || url.password) throw new WebhookPolicyError("Webhook URL must not contain credentials");
  if (url.hash) throw new WebhookPolicyError("Webhook URL must not contain a fragment");
  if (url.port !== "") throw new WebhookPolicyError("Webhook URL must use the default HTTPS port");
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || host.includes(":")) throw new WebhookPolicyError("Webhook URL must not use an IPv6 address");
  if (/^\d+(\.\d+){0,3}$/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.length !== 4 || parts.some(p => !Number.isInteger(p) || p < 0 || p > 255)) throw new WebhookPolicyError("Webhook host is not a valid address");
    if (ipv4Blocked(parts)) throw new WebhookPolicyError("Webhook host is a private or reserved address");
  }
  if (!host.includes(".") || host === "localhost" || LOCAL_HOST_SUFFIXES.some(s => host.endsWith(s))) {
    throw new WebhookPolicyError("Webhook host must be a public domain name");
  }
  return url;
}

export interface WebhookDelivery {
  readonly id: string;
  readonly event: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** Builds one signed delivery. `secret` is the organization's own webhook secret (at least 32 bytes). */
export function buildWebhookDelivery(input: {
  event: string;
  payload: unknown;
  secret: string | Uint8Array;
  timestampMs: number;
  deliveryId?: string;
}): WebhookDelivery {
  if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(input.event)) throw new WebhookPolicyError("Webhook event name is not valid");
  const body = JSON.stringify({ event: input.event, at: new Date(input.timestampMs).toISOString(), data: input.payload });
  if (body === undefined) throw new WebhookPolicyError("Webhook payload is not serializable");
  if (Buffer.byteLength(body) > WEBHOOK_MAX_PAYLOAD_BYTES) throw new WebhookPolicyError("Webhook payload exceeds 256 KiB");
  const id = input.deliveryId ?? randomUUID();
  return {
    id,
    event: input.event,
    body,
    headers: {
      "content-type": "application/json",
      [WEBHOOK_SIGNATURE_HEADER]: signWebhook(input.secret, body, input.timestampMs),
      [WEBHOOK_EVENT_HEADER]: input.event,
      [WEBHOOK_DELIVERY_HEADER]: id,
    },
  };
}

/** True for failures worth another attempt. Redirects and other 4xx answers are final. */
export function isRetryableStatus(status: number | null): boolean {
  if (status === null) return true; // network error or timeout
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** Delay before the next attempt, or null when no attempts remain. `attempt` counts from 1. */
export function nextRetryDelayMs(attempt: number): number | null {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new RangeError("attempt starts at 1");
  return attempt >= WEBHOOK_MAX_ATTEMPTS ? null : WEBHOOK_RETRY_DELAYS_MS[attempt - 1] ?? null;
}

export type AttemptOutcome = { ok: true; status: number } | { ok: false; status: number | null; retryable: boolean };

/**
 * One POST attempt. Never follows redirects, never reads more than a small response
 * prefix, and reports only the status code (response bodies are not stored).
 */
export async function attemptWebhookDelivery(
  url: URL,
  delivery: WebhookDelivery,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<AttemptOutcome> {
  let status: number | null = null;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      redirect: "error",
      headers: delivery.headers,
      body: delivery.body,
      signal: AbortSignal.timeout(WEBHOOK_ATTEMPT_TIMEOUT_MS),
    });
    status = res.status;
    await res.body?.cancel().catch(() => undefined);
    if (res.status >= 200 && res.status <= 299) return { ok: true, status };
  } catch {
    status = null;
  }
  return { ok: false, status, retryable: isRetryableStatus(status) };
}
