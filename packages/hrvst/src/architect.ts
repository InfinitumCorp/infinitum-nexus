/**
 * :\ARCHITECT\ feeds HRVST the run of its own loop: intent to score to performed to verified, timed.
 * The owner gets a record of what the product did for them, which is the same evidence Architect
 * keeps, minus the payloads.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const ARCHITECT_SOURCES = ["app_activity"] as const;

/** The :\ARCHITECT\ collector for one owner. */
export function architectCollector(options: InWireOptions): Collector {
  return inWire("architect", options);
}

export type ArchitectStage = "scored" | "performed" | "verified" | "failed";

/** Mark one step of a scored task with its score id. */
export function captureRun(collector: Collector, scoreId: string, stage: ArchitectStage, durationMs?: number) {
  return collector.collect({ source: "app_activity", scoreId, feature: "run", action: stage, ...(durationMs !== undefined ? { durationMs } : {}) });
}
