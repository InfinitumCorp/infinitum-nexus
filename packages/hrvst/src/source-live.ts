/**
 * Built-in live sources for the service ticker.
 *
 * Each factory returns a `PipelineSource` whose `read()` produces a capture payload or `null`. The
 * history buffers a real device fills (location stream, sensor stream, fence set) live on `props`
 * so the server can feed them from the app or the OS.
 */
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { LatLon } from "@infinitum/sense";
import type { BrowserVitals } from "./telemetry.ts";
import type { SensorKind } from "./sensor.ts";
import type { Fix, Geofence } from "./location.ts";
import { Receiver } from "./livesync.ts";
import { watchPresence } from "./agent.ts";
import type { PipelineSource } from "./collect.ts";
import { haversineM } from "@infinitum/sense";

export interface Props {
  /** Where the browser writes its vitals file. */
  vitalsFile?: string;
  /** The most recent fix from the device stream. */
  location?: { current?: Fix; origin?: LatLon; batteryPct?: number; speedMps?: number };
  /** Latest reading per sensor kind. */
  sensor?: Partial<Record<SensorKind, { value: number; at: number }>>;
  /** Fences the handset watches, and the ones it is inside. */
  fence?: { list: Geofence[]; inside: Set<string> };
  /** Clock the watcher credentials were minted against. */
  clock?: () => Date;
}

type PropsLike = { receiver?: Receiver; props?: Props; appQueue?: Record<string, unknown>[]; mediaQueue?: Record<string, unknown>[] };

const DEFAULT: (p: Props) => PipelineSource[] = (p: Props) => [locationSource({ props: p }), sensorSource({ props: p })];

const FACTORIES: Record<string, (p: Props) => PipelineSource[]> = {
  veil: (p) => [browserSource({ props: p }), locationSource({ props: p })],
  spectre: (p) => [locationSource({ props: p })],
  eon: (p) => [sensorSource({ props: p }), locationSource({ props: p })],
  aether: (p) => [locationSource({ props: p }), sensorSource({ props: p })],
  odin: (p) => [locationSource({ props: p }), sensorSource({ props: p })],
  eidetic: (p) => [locationSource({ props: p })],
};

function stale(at: number, maxAgeMs: number, now = Date.now()): boolean {
  return now - at > maxAgeMs;
}

function receiver(p: PropsLike): Receiver {
  return (p.receiver ??= new Receiver());
}

function windowed(base: string): string {
  return base.replace(/\.json$/i, "") + ".biz.json";
}

// ── location ────────────────────────────────────────────────────────────────────────────────────

/** The last device fix, masked by the collector. */
export function locationSource(p: PropsLike): PipelineSource {
  return {
    id: "location",
    read() {
      const live = p.props?.location;
      if (!live?.current) return null;
      const f = live.current;
      const payload: Record<string, unknown> = { lat: f.lat, lon: f.lon };
      if (f.accuracyM !== undefined) payload.accuracyM = f.accuracyM;
      if (f.speedMps !== undefined) payload.speedMps = f.speedMps;
      if (f.headingDeg !== undefined) payload.headingDeg = f.headingDeg;
      if (live.origin) {
        payload.originLat = live.origin.lat;
        payload.originLon = live.origin.lon;
      }
      if (live.batteryPct !== undefined) payload.batteryPct = live.batteryPct;
      return payload;
    },
  };
}

/** Crossed zones since the last pass. */
export function geofenceSource(p: PropsLike): PipelineSource {
  const pending: Record<string, unknown>[] = [];
  return {
    id: "geofence",
    read() {
      const fence = p.props?.fence;
      const fix = p.props?.location?.current;
      if (!fence || !fix) return pending.shift() ?? null;
      for (const f of fence.list) {
        const insideNow = haversineM(f.centre, fix) <= f.radiusM;
        const was = fence.inside.has(f.id);
        if (insideNow && !was) {
          fence.inside.add(f.id);
          pending.push({ zone: f.label, event: "enter", geohash: "", plus: "" });
        } else if (!insideNow && was) {
          fence.inside.delete(f.id);
          pending.push({ zone: f.label, event: "exit", geohash: "", plus: "" });
        }
      }
      return pending.shift() ?? null;
    },
  };
}

// ── browser ────────────────────────────────────────────────────────────────────────────────────

/** Vitals from the file the extension writes, windowed to a bundle. */
export function browserSource(p: PropsLike): PipelineSource {
  const windowStart = Date.now();
  return {
    id: "browser_vitals",
    read() {
      const base = p.props?.vitalsFile;
      if (!base) return null;
      const now = Date.now();
      if (now - windowStart > 60_000) return null;
      const file = windowed(base);
      const live = base.replace(/\.json$/i, "") + ".live";
      if (existsSync(live)) {
        const raw = readFileSync(live, "utf8").trim();
        const parts = JSON.parse(raw || "[]") as BrowserVitals[];
        if (parts.length === 0) return null;
        const tabCount = Math.max(...parts.map((v) => v.tabCount ?? 0));
        const visibleTabs = parts.reduce((s, v) => s + (v.visibleTabs ?? 0), 0);
        const last = parts[parts.length - 1];
        return { tabCount, visibleTabs, ...last, bundle: parts.length, cidHash: hashOf(last) } as unknown as Record<string, unknown>;
      }
      if (!existsSync(file)) return null;
      const v = JSON.parse(readFileSync(file, "utf8")) as BrowserVitals;
      return { ...v };
    },
  };
}

function hashOf(v: BrowserVitals): string {
  return Buffer.from(JSON.stringify(v)).toString("base64").slice(0, 12);
}

// ── vitals receiver pair ─────────────────────────────────────────────────────────────────────

/** Receive vitals over HTTP once the watcher credential has been minted. */
export function receiverSource(p: PropsLike): PipelineSource {
  const r = receiver(p);
  return {
    id: "browser_vitals",
    read() {
      const next = r.pop();
      if (!next) return null;
      return { ...next };
    },
  };
}

// ── sensors ───────────────────────────────────────────────────────────────────────────────────

/** Every fresh sensor reading, youngest kind first. */
export function sensorSource(p: PropsLike): PipelineSource {
  const kinds: SensorKind[] = ["lux", "hpa", "db", "motion", "celsius"];
  const emitted = new Map<SensorKind, number>();
  return {
    id: "sensor",
    read() {
      const now = Date.now();
      const oldest = (k: SensorKind) => emitted.get(k) ?? 0;
      for (const kind of kinds) {
        const reading = p.props?.sensor?.[kind];
        if (!reading || stale(reading.at, 30_000, now) || oldest(kind) >= reading.at) continue;
        emitted.set(kind, reading.at);
        return { kind, value: reading.value };
      }
      return null;
    },
  };
}

// ── app activity and media ───────────────────────────────────────────────────────────────────

/** Account activity events the host enqueues. */
export function activitySource(p: PropsLike & { appQueue: Record<string, unknown>[] }): PipelineSource {
  return {
    id: "app_activity",
    read() {
      const next = p.appQueue.shift();
      if (!next) return null;
      return { ...next, sessionId: next.sessionId ?? randomUUID() };
    },
  };
}

/** Media captures the host enqueues. */
export function mediaSource(p: PropsLike & { mediaQueue: Record<string, unknown>[] }): PipelineSource {
  return {
    id: "media",
    read() {
      const next = p.mediaQueue.shift();
      return next ? { ...next } : null;
    },
  };
}

/** Build the default ticker for a product from the props it has. */
export function defaultPipeline(product: string, props: Props): PipelineSource[] {
  const factory = FACTORIES[product] ?? DEFAULT;
  return factory(props);
}

/** Re-exported so callers of the live sources also get the presence watcher. */
export { watchPresence };
