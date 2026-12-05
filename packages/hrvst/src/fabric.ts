/**
 * FABRIC feeds HRVST call and thread shape. FABRIC already encrypts the content; HRVST adds only
 * durations and counts, so a call looks like "forty minutes, two ends" and nothing more.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const FABRIC_SOURCES = ["app_activity", "mail_metadata"] as const;

/** The FABRIC collector for one owner. */
export function fabricCollector(options: InWireOptions): Collector {
  return inWire("fabric", options);
}

/** Record a finished call by its thread and length. */
export function captureCall(collector: Collector, threadId: string, seconds: number) {
  return collector.collect({ source: "app_activity", feature: "call", action: "ended", threadId, callSeconds: seconds });
}

/** Record thread activity, counted rather than read. */
export function captureThread(collector: Collector, threadId: string, messages: number) {
  return collector.collect({ source: "app_activity", feature: "thread", action: "message", threadId, durationMs: 0, sessionId: threadId, messages });
}
