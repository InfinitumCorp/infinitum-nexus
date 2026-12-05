/**
 * Firmament Network feeds HRVST its own record traffic: when the ledger took a write and of which
 * kind. Hashes are already public, so nothing is broadened by recording them.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const FIRMAMENT_SOURCES = ["app_activity"] as const;

/** The Firmament collector for one owner. */
export function firmamentCollector(options: InWireOptions): Collector {
  return inWire("firmament", options);
}

/** Record an append of a given record type. */
export function captureAppend(collector: Collector, recordType: string, seq: number) {
  return collector.collect({ source: "app_activity", feature: "ledger", action: "append", recordType, seq });
}
