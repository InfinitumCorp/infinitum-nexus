/**
 * Profile coaching. Compare what the owner holds with what they said they want, and say so plainly.
 *
 * It reads counts, not payloads: which sources and categories the owner captured, how many, and how
 * recent. Advice never implies more precision than the counts support.
 */
import type { SourceId } from "./source.ts";

export interface CoachPacket {
  source: SourceId;
  quality: number;
  capturedAt: string;
  categories?: readonly string[];
}

export interface CoachProfile {
  target: Readonly<Record<string, number>>;
  notes?: string;
}

export type AdviceKind = "more" | "quality" | "recency";

export interface Advice {
  kind: AdviceKind;
  key: string;
  message: string;
  priority: number;
}

const DAY_MS = 86_400_000;
const ACTIVE_DAYS = 30;

/** How much of the target the owner already holds, 0–1. */
export function profileCoverage(packets: readonly CoachPacket[], profile: CoachProfile): number {
  const categories = profile?.target ?? {};
  const entries = Object.entries(categories).filter(([, n]) => n > 0);
  if (entries.length === 0) return 1;
  const got = entries.reduce((sum, [cat, want]) => {
    const have = packets.filter((p) => (p.categories ?? []).includes(cat)).length;
    return sum + Math.min(1, have / want);
  }, 0);
  return Math.round((got / entries.length) * 1000) / 1000;
}

const SOURCE_CODES: Record<string, string> = {
  location: "location",
  browser: "browser_vitals",
  app: "app_activity",
  mail: "mail_metadata",
  sensor: "sensor",
  media: "media",
  fence: "geofence",
  forecast: "forecast_feature",
};

/** A key is a source when it is a source name or a one-word code for one. */
function asSource(key: string): string | undefined {
  return SOURCE_CODES[key] ?? (SOURCES.has(key) ? key : undefined);
}

/** Keys that name a source and are also measured in records per day. */
const SOURCES = new Set<string>(Object.values(SOURCE_CODES));

/** Packets per day for recent packets. */
function rate(list: readonly { capturedAt: string }[], days: number): number {
  return list.length / days;
}

/**
 * Course correction. Every note names one thing to change; the highest priority is first.
 *
 * Sources are measured in records per day, so a target of five locations means five a day across the
 * window. Categories that are not source names are absolute counts.
 */
export function coach(packets: readonly CoachPacket[], profile: CoachProfile, now = new Date()): Advice[] {
  const advice: Advice[] = [];
  const recent = packets.filter((p) => now.getTime() - Date.parse(p.capturedAt) <= ACTIVE_DAYS * DAY_MS);

  for (const [key, want] of Object.entries(profile.target)) {
    if (want <= 0) continue;
    const source = asSource(key);
    if (source) {
      const list = recent.filter((p) => p.source === source || (p.categories ?? []).includes(key));
      const have = list.length === 0 ? 0 : Math.floor(rate(list, ACTIVE_DAYS));
      if (have < Math.floor(want)) {
        advice.push({
          kind: "more",
          key,
          priority: 60,
          message: `You target ${want} ${key} a day; you are collecting ${have}.`,
        });
      }
      continue;
    }
    const haveCount = recent.filter((p) => (p.categories ?? []).includes(key)).length;
    if (haveCount < want) {
      advice.push({ kind: "more", key, priority: Math.round(((want - haveCount) / want) * 80) + 20, message: `You asked for ${want} ${key} this month and have ${haveCount}.` });
    }
  }

  for (const [source, list] of bySource(recent)) {
    if (list.length === 0) continue;
    const avg = list.reduce((s, p) => s + p.quality, 0) / list.length;
    if (avg < 0.4) advice.push({ kind: "quality", key: source, priority: 40, message: `${source} packets average quality ${avg.toFixed(2)}; tighten the interval or the accuracy.` });
  }

  const last = recent.map((p) => Date.parse(p.capturedAt)).sort((a, b) => b - a)[0];
  if (last !== undefined && now.getTime() - last > 3 * DAY_MS) {
    advice.push({ kind: "recency", key: "gap", priority: 90, message: "Nothing captured for three days. Check consent and that the device is running." });
  }

  return advice.sort((a, b) => b.priority - a.priority || a.key.localeCompare(b.key));
}

function bySource(packets: readonly CoachPacket[]): Map<string, CoachPacket[]> {
  const out = new Map<string, CoachPacket[]>();
  for (const p of packets) out.set(p.source, [...(out.get(p.source) ?? []), p]);
  return out;
}

/** The one thing to do next, or null when the profile is covered. */
export function nextAction(advice: readonly Advice[]): Advice | null {
  return advice[0] ?? null;
}
