/**
 * ODIN° feeds HRVST its missions: where the squad element was, what the sensors read and what the
 * optics captured. Registry-only for now — the head exists so the military suite can wire it the day
 * ODIN point in.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";
import type { SensorKind } from "./sensor.ts";
import type { Fix } from "./location.ts";
import type { MediaPayload } from "./media.ts";

export const ODIN_SOURCES = ["location", "sensor", "media"] as const;

/** The ODIN collector for one owner. */
export function odinCollector(options: InWireOptions): Collector {
  return inWire("odin", options);
}

/** Report a fix tagged with its mission. */
export function captureMissionFix(collector: Collector, missionId: string, fix: Fix) {
  return collector.collect({ source: "location", missionId, ...fix });
}

/** Report a sensor reading tagged with its mission. */
export function captureMissionReading(collector: Collector, missionId: string, kind: SensorKind, value: number) {
  return collector.collect({ source: "sensor", missionId, kind, value });
}

/** Report an optic capture tagged with its mission. */
export function captureOptic(collector: Collector, missionId: string, payload: MediaPayload) {
  return collector.collect({ source: "media", missionId, ...payload });
}
