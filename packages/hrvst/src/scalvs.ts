/**
 * SCALVS.ai feeds HRVST what its agents did: which kind of agent ran and whether the task succeeded.
 * Token counts stay in SCALVS billing; the owner gets the outcome record.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const SCALVS_SOURCES = ["app_activity"] as const;

/** The SCALVS collector for one owner. */
export function scalvsCollector(options: InWireOptions): Collector {
  return inWire("scalvs", options);
}

/** Record a finished agent task. */
export function captureAgentTask(collector: Collector, agentType: string, success: boolean, durationMs: number) {
  return collector.collect({ source: "app_activity", agentType, feature: "agent", action: success ? "done" : "failed", durationMs });
}
