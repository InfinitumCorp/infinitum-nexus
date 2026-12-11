/**
 * Browser vitals: what the tab is costing, never which page is open.
 *
 * Values come from the Performance and Battery Status APIs, or from a `chrome.runtime` message in an
 * extension. Unsupported APIs yield `null` fields, not zeros, so a missing battery cannot look like
 * a full one.
 */
export interface BrowserVitals {
  tabCount?: number;
  visibleTabs?: number;
  heapMb?: number | null;
  heapLimitMb?: number | null;
  batteryPct?: number | null;
  charging?: boolean | null;
  connection?: string | null;
  rttMs?: number | null;
}

export type Environment = "worker" | "service-worker" | "document";

export interface VitalsSource {
  env: Environment;
  memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } | null;
  battery?: { level: number; charging: boolean } | null;
  connection?: { effectiveType?: string; rtt?: number } | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Normalise a raw environment into a payload the collector accepts. */
export function vitalsPayload(source: VitalsSource, tabCount: number, visibleTabs = tabCount): BrowserVitals {
  if (!Number.isFinite(tabCount) || tabCount < 0) throw new Error("tabCount must be a non-negative number");
  if (visibleTabs < 0 || visibleTabs > tabCount) throw new Error("visibleTabs must be between 0 and tabCount");
  const payload: BrowserVitals = { tabCount: Math.floor(tabCount), visibleTabs: Math.floor(visibleTabs) };
  if (source.memory) {
    payload.heapMb = round1(source.memory.usedJSHeapSize / 1024 / 1024);
    payload.heapLimitMb = round1(source.memory.jsHeapSizeLimit / 1024 / 1024);
  } else {
    payload.heapMb = null;
    payload.heapLimitMb = null;
  }
  if (source.battery) {
    payload.batteryPct = Math.round(source.battery.level * 100);
    payload.charging = source.battery.charging;
  } else {
    payload.batteryPct = null;
    payload.charging = null;
  }
  if (source.connection) {
    payload.connection = source.connection.effectiveType ?? "unknown";
    payload.rttMs = source.connection.rtt ?? null;
  } else {
    payload.connection = null;
    payload.rttMs = null;
  }
  return payload;
}

export type Pressure = "none" | "tabs" | "memory" | "both";

/** Name the pressure so UIs can offer to close tabs instead of closing the app. */
export function pressure(v: Pick<BrowserVitals, "tabCount" | "heapMb" | "heapLimitMb">): Pressure {
  const tabs = (v.tabCount ?? 0) >= 40;
  const memory = v.heapMb != null && v.heapLimitMb != null && v.heapLimitMb > 0 && v.heapMb / v.heapLimitMb > 0.8;
  if (tabs && memory) return "both";
  if (tabs) return "tabs";
  if (memory) return "memory";
  return "none";
}

/** Read the real platform globals when they exist, without assuming any of them do. */
export function readVitalsEnvironment(scope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>): VitalsSource {
  const perf = scope.performance as { memory?: VitalsSource["memory"] } | undefined;
  const nav = scope.navigator as { connection?: VitalsSource["connection"]; getBattery?: () => Promise<{ level: number; charging: boolean }> } | undefined;
  const serviceWorker = (scope as { serviceWorker?: unknown }).serviceWorker !== undefined;
  return {
    env: typeof scope.document !== "undefined" ? "document" : serviceWorker ? "service-worker" : "worker",
    memory: perf?.memory ?? null,
    battery: null,
    connection: nav?.connection ?? null,
  };
}
