/**
 * Watch a subject for identity changes.
 *
 * A query is a fact at a moment; a watch is the same fact checked again on demand. A watch can name
 * a threshold and the comparison that matters (a handle appearing, a mail dropping), so a caller is
 * told "something changed" only when the change crosses its bar.
 */
import type { IdentityResult } from "./interface.ts";

export type ChangeOp = "appeared" | "vanished" | "count_rose" | "count_fell";

export interface Watch {
  id: string;
  subject: string;
  source: string;
  op: ChangeOp;
  threshold: number;
  createdAt: string;
  paused: boolean;
  /** The observation last reported, so a repeat does not fire twice. */
  last?: number;
}

export interface WatchedObservation {
  subject: string;
  source: string;
  /** How many records the source holds for the subject. */
  count: number;
  at: string;
}

export type WatchEvent =
  | { fired: true; watch: Watch; before: number; after: number; why: string }
  | { fired: false; watch: Watch; reason: "paused" | "quiet" | "missing" };

let n = 0;

export function watch(subject: string, source: string, op: ChangeOp, threshold = 1, createdAt = new Date()): Watch {
  if (!subject.trim() || !source.trim()) throw new Error("A watch needs a subject and a source");
  if (!Number.isInteger(threshold) || threshold < 0) throw new Error("threshold must be a non-negative integer");
  n = (n + 1) % 100_000;
  return { id: `wch_${createdAt.getTime().toString(36)}_${n.toString(36)}`, subject, source, op, threshold, createdAt: createdAt.toISOString(), paused: false };
}

function crossed(w: Watch, before: number, after: number): { crossed: boolean; why: string } {
  switch (w.op) {
    case "appeared":
      return { crossed: before < w.threshold && after >= w.threshold, why: `${before} → ${after} records` };
    case "vanished":
      return { crossed: before >= w.threshold && after < w.threshold, why: `${before} → ${after} records` };
    case "count_rose":
      return { crossed: after - before >= w.threshold, why: `rose ${after - before}` };
    case "count_fell":
      return { crossed: before - after >= w.threshold, why: `fell ${before - after}` };
  }
}

/** Judge one watch against a fresh observation. */
export function judge(w: Watch, observation: WatchedObservation | undefined): WatchEvent {
  if (w.paused) return { fired: false, watch: w, reason: "paused" };
  if (!observation) return { fired: false, watch: w, reason: "missing" };
  const before = w.last ?? 0;
  const { crossed: hit, why } = crossed(w, before, observation.count);
  if (!hit) return { fired: false, watch: w, reason: "quiet" };
  return { fired: true, watch: { ...w, last: observation.count }, before, after: observation.count, why };
}

/** One line to show a person. */
export function describeEvent(e: WatchEvent, result?: IdentityResult): string {
  if (!e.fired) return `${e.watch.source}: nothing notable (${e.reason})`;
  const confidence = result ? ` at ${Math.round(result.confidence * 100)}% confidence` : "";
  return `${e.watch.source} changed${confidence}: ${e.why}`;
}

/** Rule when a change is worth telling the owner about. */
export function notable(result: IdentityResult, minConfidence = 0.5): boolean {
  return result.confidence >= minConfidence && Object.keys(result.attributes).length > 0;
}
