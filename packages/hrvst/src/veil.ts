/**
 * VEIL</> feeds HRVST two things and only two things: how hard the browser is working, and roughly
 * where it is. No tab titles, no addresses.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";
import type { BrowserVitals } from "./telemetry.ts";
import type { Fix } from "./location.ts";

export const VEIL_SOURCES = ["browser_vitals", "location"] as const;

/** The VEIL collector for one owner. */
export function veilCollector(options: InWireOptions): Collector {
  return inWire("veil", options);
}

/** Report the tab and memory load, and the handset fix if the owner allows location. */
export async function captureBrowserWorkload(collector: Collector, vitals: BrowserVitals, fix?: Fix) {
  const load = await collector.collect({ source: "browser_vitals", ...vitals });
  const place = fix ? await collector.collect({ source: "location", ...fix }) : null;
  return { load, place };
}
