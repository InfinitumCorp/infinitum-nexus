/**
 * E(O)N feeds HRVST from the wearable: sensor readings, what the earpiece was asked to do, and where
 * it was. E(O)N is a military edition, so its data stays out of the shared platform gateway; HRVST
 * still holds it for the owner.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";
import type { SensorKind } from "./sensor.ts";
import type { Fix } from "./location.ts";

export const EON_SOURCES = ["sensor", "app_activity", "location"] as const;

/** The E(O)N collector for one owner. */
export function eonCollector(options: InWireOptions): Collector {
  return inWire("eon", options);
}

/** Report one reading from the earpiece. */
export function captureReading(collector: Collector, kind: SensorKind, value: number) {
  return collector.collect({ source: "sensor", kind, value });
}

/** Report an intent the wearer spoke. */
export function captureIntent(collector: Collector, intent: string, matched: boolean) {
  return collector.collect({ source: "app_activity", feature: "intent", action: matched ? "matched" : "unmatched", sessionId: intent });
}

/** Report a fix taken while the device is moving. */
export function captureWearableFix(collector: Collector, fix: Fix) {
  return collector.collect({ source: "location", ...fix });
}
