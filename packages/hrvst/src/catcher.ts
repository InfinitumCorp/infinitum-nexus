/**
 * Built-in catchers. A catcher may intercept a source before it is redacted, or flag a packet
 * without stopping it.
 *
 * Interceptors are ordered most-specific first. A catcher that throws never blocks the product: the
 * hub records a drop of reason `invalid` and moves on.
 */
import type { SourceId } from "./source.ts";

export type Verdict = "intercept" | "flag" | "pass";

export interface CatcherInput {
  source: SourceId;
  payload: Readonly<Record<string, unknown>>;
  owner: string;
  product: string;
}

export interface Catcher {
  id: string;
  sources: readonly SourceId[];
  verdict: Verdict;
  /** Why the verdict, shown in the drop log. */
  reason: string;
  /** Ordered; lower runs first. */
  priority: number;
  test(input: CatcherInput): boolean;
}

export type CatcherInputSpec = Omit<Catcher, "priority"> & { priority?: number };

export function catcher(spec: CatcherInputSpec): Catcher {
  if (spec.sources.length === 0) throw new Error(`Catcher ${spec.id} watches no source`);
  if (!spec.reason.trim()) throw new Error(`Catcher ${spec.id} needs a reason`);
  const priority = spec.priority ?? 100;
  if (!Number.isInteger(priority)) throw new Error("catcher priority must be an integer");
  return { ...spec, sources: [...spec.sources], priority };
}

const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Live media is expensive: intercept it unless a live session is already running. */
export const liveLastCatcher = catcher({
  id: "media.live-last",
  sources: ["media"],
  verdict: "intercept",
  reason: "live capture already running; wait for the next slot",
  test: ({ payload }) => payload.live === true,
});

const LOW_BATTERY = 15;
const SLOW_SPEED = 0.5;
const FAR_FROM_HOME_M = 1_000;

/** At low battery and standing still, the fix will not move: skip it. */
export const idleLowBatteryCatcher = catcher({
  id: "location.idle-low-battery",
  sources: ["location"],
  verdict: "intercept",
  reason: `battery at or below ${LOW_BATTERY}% and the device is not moving`,
  test: ({ payload }) => {
    const level = number(payload.batteryPct);
    const speed = number(payload.speedMps);
    return level !== undefined && level <= LOW_BATTERY && (speed === undefined || speed < SLOW_SPEED);
  },
});

/** Stationary fixes within a known radius of the last one are redundant. */
export const nearDuplicateCatcher = catcher({
  id: "location.near-duplicate",
  sources: ["location"],
  verdict: "intercept",
  reason: `within ${FAR_FROM_HOME_M} m of the last fix with no movement`,
  test: ({ payload }) => {
    const metres = number(payload.metresFromLast);
    const speed = number(payload.speedMps);
    return metres !== undefined && metres < FAR_FROM_HOME_M && (speed ?? 0) < SLOW_SPEED;
  },
});

/** Coach sessions only matter while the owner is watching them live. */
export const hiddenTabCatcher = catcher({
  id: "browser.hidden",
  sources: ["browser_vitals"],
  verdict: "intercept",
  reason: "no tab is visible",
  test: ({ payload }) => number(payload.visibleTabs) === 0,
});

/** A mail burst is only worth a record when something distinctive happened. */
export const quietMailCatcher = catcher({
  id: "mail.quiet",
  sources: ["mail_metadata"],
  verdict: "flag",
  reason: "ordinary mail: no attachment, one recipient",
  test: ({ payload }) => payload.hasAttachment !== true && number(payload.recipientCount) === 1,
});

/** A sensor at its bound while the room is fine is probably saturated, not news. */
export const saturatedSensorCatcher = catcher({
  id: "sensor.saturated",
  sources: ["sensor"],
  verdict: "flag",
  reason: "reading sits at the sensor bound",
  test: ({ payload }) => payload.kind === "lux" && (number(payload.value) ?? 0) > 100_000,
});

export const BUILTIN_CATCHERS: readonly Catcher[] = Object.freeze([
  liveLastCatcher,
  hiddenTabCatcher,
  idleLowBatteryCatcher,
  nearDuplicateCatcher,
  quietMailCatcher,
  saturatedSensorCatcher,
]);

/** Pick the catcher that applies to an input, most specific first. */
export function matchCatcher(catchers: readonly Catcher[], input: CatcherInput): Catcher | undefined {
  const applicable = catchers.filter((c) => c.sources.includes(input.source)).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  for (const c of applicable) {
    try {
      if (c.test(input)) return c;
    } catch {
      continue;
    }
  }
  return undefined;
}
