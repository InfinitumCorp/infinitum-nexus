/**
 * A vitals file the browser side writes.
 *
 * The extension service worker (or any host) writes `{path}.json` beside a `.live` marker; the
 * monitor reads it on every tick while the marker exists and ingests it for a consented owner.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import type { Monitor } from "./monitor.ts";
import type { Collection } from "./collect.ts";

export interface VitalsFile {
  tabCount?: number;
  visibleTabs?: number;
  heapMb?: number | null;
  heapLimitMb?: number | null;
  batteryPct?: number | null;
  charging?: boolean | null;
  connection?: string | null;
  rttMs?: number | null;
}

export function vitalsPath(base: string): string {
  return base.replace(/\.json$/i, "") + ".json";
}

export function liveMarker(base: string): string {
  return base.replace(/\.json$/i, "") + ".live";
}

export function writeVitals(base: string, vitals: VitalsFile): void {
  writeFileSync(vitalsPath(base), JSON.stringify(vitals));
  writeFileSync(liveMarker(base), String(Date.now()));
}

export function clearVitals(base: string): void {
  unlinkIfPresent(liveMarker(base));
  unlinkIfPresent(vitalsPath(base));
}

function unlinkIfPresent(file: string): void {
  if (existsSync(file)) unlinkSync(file);
}

/** A reading outside these bounds is treated as a fault and skipped. */
const BOUNDS = { tabCount: 5_000, heapMb: 1_000_000, batteryPct: 100 } as const;

export function readVitalsFile(base: string): VitalsFile | null {
  const file = vitalsPath(base);
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as VitalsFile;
    if (!v || typeof v !== "object") return null;
    for (const key of ["tabCount", "heapMb", "batteryPct"] as const) {
      const value = v[key];
      if (typeof value === "number" && (!Number.isFinite(value) || value < 0 || value > BOUNDS[key])) return null;
    }
    return v;
  } catch {
    return null;
  }
}

/** Read the file and capture it if the reading is sound. Returns the drop reason otherwise. */
export async function ingestVitalsFile(monitor: Monitor, base: string, owner: string): Promise<Collection | null> {
  if (!existsSync(liveMarker(base))) return null;
  const v = readVitalsFile(base);
  if (!v) return { ok: false, reason: "invalid", detail: "vitals file unreadable, breached or out of bounds" };
  const r = await monitor.capture("veil", owner, { source: "browser_vitals", ...v });
  return r.ok ? { ok: true, packetId: r.packet.id, quality: r.packet.quality } : { ok: false, reason: r.reason, detail: r.detail };
}
