import { buildWebhookDelivery, attemptWebhookDelivery } from "./webhook-delivery.ts";
import type { AttemptOutcome } from "./webhook-delivery.ts";

/**
 * Sends the deliveries that are due (Labyrinth item 7). The host calls this on a timer. It signs each attempt with the
 * endpoint's own secret and a fresh timestamp, sends it with the no-redirect, time-limited policy in
 * `attemptWebhookDelivery`, and records the outcome. Nothing here is reachable over HTTP.
 */
export interface WebhookDeliverySource {
  dueWebhookDeliveries(nowMs: number, limit?: number): {
    orgId: string;
    delivery: { id: string; event: string; data: Record<string, string>; attempts: number };
    url: string;
    secret: string;
  }[];
  recordWebhookAttempt(orgId: string, deliveryId: string, outcome: AttemptOutcome, nowMs: number): unknown;
}

export interface DeliveryRunSummary { attempted: number; delivered: number; rescheduled: number; dropped: number }

export async function deliverDueWebhooks(
  source: WebhookDeliverySource,
  options: { nowMs: () => number; fetchImpl?: typeof fetch; limit?: number },
): Promise<DeliveryRunSummary> {
  const summary: DeliveryRunSummary = { attempted: 0, delivered: 0, rescheduled: 0, dropped: 0 };
  const due = source.dueWebhookDeliveries(options.nowMs(), options.limit ?? 50);
  for (const item of due) {
    const now = options.nowMs();
    const delivery = buildWebhookDelivery({
      event: item.delivery.event,
      payload: item.delivery.data,
      secret: item.secret,
      timestampMs: now,
      deliveryId: item.delivery.id,
    });
    const outcome = await attemptWebhookDelivery(new URL(item.url), delivery, options.fetchImpl);
    summary.attempted++;
    const result = source.recordWebhookAttempt(item.orgId, item.delivery.id, outcome, options.nowMs());
    if (result === "delivered") summary.delivered++;
    else if (result === "rescheduled") summary.rescheduled++;
    else if (result === "dropped") summary.dropped++;
  }
  return summary;
}
