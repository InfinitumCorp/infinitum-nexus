import { randomBytes, randomUUID } from "node:crypto";
import { assertWebhookUrl, WebhookPolicyError } from "./webhook-delivery.ts";

/**
 * Webhook administration (Labyrinth item 7). An organization registers HTTPS endpoints that receive signed
 * deliveries. Each endpoint has its own 256-bit signing secret, generated here and returned to the administrator
 * once, at creation. Listings never include the secret. The secret is stored inside the organization's encrypted
 * snapshot, so no other organization can read or sign for it.
 */

/** Events an endpoint may subscribe to. Only events Labyrinth actually emits are listed. */
export const WEBHOOK_EVENTS = ["push", "commit_status", "repository.create", "repository.delete"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_MAX_PER_ORG = 20;
/** Undelivered items kept per organization. When full, the oldest pending delivery is dropped to make room. */
export const WEBHOOK_QUEUE_MAX = 1000;
export const WEBHOOK_SECRET_BYTES = 32;
const MAX_EVENTS_PER_HOOK = WEBHOOK_EVENTS.length;

/** Stored endpoint. The secret never leaves the server except in the create response. */
export interface StoredWebhook {
  id: string;
  url: string;
  events: WebhookEvent[];
  secret: string;
  createdAt: string;
}

/**
 * One delivery waiting for an attempt. The body is built at attempt time from `data` (signed with a fresh timestamp),
 * so the stored record holds only event metadata and no secret. `id` is stable across retries for receiver de-duplication.
 */
export interface PendingWebhookDelivery {
  id: string;
  hookId: string;
  event: WebhookEvent;
  data: Record<string, string>;
  attempts: number;
  nextAt: string;
  createdAt: string;
}

/** What administrators see in a listing: no secret. */
export interface PublicWebhook {
  id: string;
  url: string;
  events: WebhookEvent[];
  createdAt: string;
}

export class WebhookAdminError extends Error {}

export function newWebhookSecret(): string {
  return randomBytes(WEBHOOK_SECRET_BYTES).toString("base64");
}

export function newWebhookId(): string {
  return randomUUID();
}

/** Validates the subscribed events: a non-empty list of unique known names. */
export function validWebhookEvents(events: unknown): WebhookEvent[] {
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS_PER_HOOK) {
    throw new WebhookAdminError(`events must list between 1 and ${MAX_EVENTS_PER_HOOK} known events`);
  }
  const seen = new Set<string>();
  for (const event of events) {
    if (typeof event !== "string" || !(WEBHOOK_EVENTS as readonly string[]).includes(event)) {
      throw new WebhookAdminError("unknown webhook event");
    }
    if (seen.has(event)) throw new WebhookAdminError("duplicate webhook event");
    seen.add(event);
  }
  return [...seen] as WebhookEvent[];
}

/** Validates the endpoint URL with the same policy deliveries use (public HTTPS, default port, no credentials). */
export function validWebhookUrl(url: unknown): string {
  if (typeof url !== "string") throw new WebhookAdminError("Webhook URL is required");
  try {
    return assertWebhookUrl(url).toString();
  } catch (err) {
    if (err instanceof WebhookPolicyError) throw new WebhookAdminError(err.message);
    throw err;
  }
}

/** Appends pending deliveries, keeping only the newest `WEBHOOK_QUEUE_MAX`. */
export function appendPendingDeliveries(queue: readonly PendingWebhookDelivery[], added: readonly PendingWebhookDelivery[]): PendingWebhookDelivery[] {
  return [...queue, ...added].slice(-WEBHOOK_QUEUE_MAX);
}

export function publicWebhook(hook: StoredWebhook): PublicWebhook {
  return { id: hook.id, url: hook.url, events: [...hook.events], createdAt: hook.createdAt };
}
