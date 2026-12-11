/**
 * +SPCTR™ feeds HRVST the shape of its pipelines, never a company name.
 *
 * `captureDealOutcome` is called when a deal closes; the win/loss and the industry land in the
 * owner's silo as metrics a model can use, and the mailbox metadata tells the CRM how heavy mail
 * traffic is without reading a body.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const SPECTRE_SOURCES = ["mail_metadata", "app_activity", "location"] as const;

/** The +SPCTR collector for one owner. */
export function spectreCollector(options: InWireOptions): Collector {
  return inWire("spectre", options);
}

export interface DealOutcome {
  workspaceId: string;
  industry: string;
  stage: string;
  outcome: "won" | "lost";
  valueUsd: number;
  cycleDays: number;
}

/** Record a closed deal as a pipeline metric. */
export function captureDealOutcome(collector: Collector, outcome: DealOutcome) {
  // `outcome` is both the record and its own verdict; the spread keeps the record's fields and the
  // explicit keys after it keep `action` so the two never disagree.
  return collector.collect({ source: "app_activity", ...outcome, feature: "deal.closed", action: outcome.outcome });
}

/** Record that a mailbox was polled and how much arrived, without the mail itself. */
export function captureMailVolume(collector: Collector, direction: "in" | "out", senderDomain: string, count: number) {
  return collector.collect({ source: "mail_metadata", direction, senderDomain, recipientCount: count, sizeBytes: 0, hasAttachment: false });
}

/** Record a workspace action someone took. */
export function captureWorkspaceAction(collector: Collector, workspaceId: string, feature: string, action: string) {
  return collector.collect({ source: "app_activity", workspaceId, feature, action });
}
