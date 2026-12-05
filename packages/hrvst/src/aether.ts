/**
 * ÆTHER™ feeds HRVST from a node: how a packet travelled and what the node's sensors saw, never the
 * message it carried. Military edition, so the platform gateway refuses it and HRVST holds it.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";
import type { SensorKind } from "./sensor.ts";
import type { Fix } from "./location.ts";

export const AETHER_SOURCES = ["location", "sensor"] as const;

/** The ÆTHER collector for one owner. */
export function aetherCollector(options: InWireOptions): Collector {
  return inWire("aether", options);
}

/** Report a delivered packet by hop count and latency. */
export function captureHopPath(collector: Collector, hops: number, latencyMs: number) {
  return collector.collect({ source: "sensor", kind: "motion", value: Math.min(20, hops / 10), nodeHops: hops, latencyMs });
}

/** Report the node's own position as it relays. */
export function captureNodeFix(collector: Collector, fix: Fix) {
  return collector.collect({ source: "location", ...fix });
}

/** Report an environmental reading from the node. */
export function captureNodeReading(collector: Collector, kind: SensorKind, value: number) {
  return collector.collect({ source: "sensor", kind, value });
}
