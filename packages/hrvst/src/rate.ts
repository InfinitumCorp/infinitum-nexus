/**
 * Capture rates. The device asks for 60 Hz; the owner pays for one record every few seconds.
 *
 * Each source keeps its own bucket, so sample every second and emit at the configured interval, or
 * at the fastest the device actually delivers.
 */
import type { SourceId } from "./source.ts";

export const MIN_INTERVAL_MS = 100;
export const MAX_INTERVAL_MS = 300_000;

export interface RateRule {
  /** Milliseconds between emitted records. `0` means event-driven, never rate-limited. */
  intervalMs: number;
  maxPerMinute?: number;
}

export type RateDecision = { emit: true; held: number } | { emit: false; waitMs: number; reason: "rate" | "cap" };

export function rateRule(intervalMs: number, maxPerMinute?: number): RateRule {
  if (intervalMs !== 0 && (!Number.isFinite(intervalMs) || intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS)) {
    throw new Error(`intervalMs must be 0 or between ${MIN_INTERVAL_MS} and ${MAX_INTERVAL_MS}`);
  }
  return maxPerMinute === undefined ? { intervalMs } : { intervalMs, maxPerMinute };
}

export type Clock = () => number;

export class RateLimiter {
  private readonly rules = new Map<SourceId, RateRule>();
  private readonly lastEmit = new Map<SourceId, number>();
  private readonly held = new Map<SourceId, number>();
  private readonly minute = new Map<SourceId, number[]>();

  private readonly clock: Clock;

  constructor(clock: Clock = Date.now) {
    this.clock = clock;}

  set(source: SourceId, rule: RateRule): void {
    this.rules.set(source, rule);
    if (!this.lastEmit.has(source)) this.lastEmit.set(source, -Infinity);
  }

  rule(source: SourceId): RateRule | undefined {
    return this.rules.get(source);
  }

  /** Ask whether one more record may be emitted for this source now. */
  attempt(source: SourceId): RateDecision {
    const rule = this.rules.get(source);
    const now = this.clock();
    if (!rule) {
      this.countMinute(source, now);
      return { emit: true, held: this.takeHeld(source) };
    }
    const last = this.lastEmit.get(source) ?? -Infinity;
    const elapsed = now - last;
    // An event-driven rule (interval 0) is still bounded by its per-minute cap.
    if (rule.intervalMs > 0 && elapsed < rule.intervalMs) {
      this.held.set(source, (this.held.get(source) ?? 0) + 1);
      return { emit: false, waitMs: Math.ceil(rule.intervalMs - elapsed), reason: "rate" };
    }
    if (rule.maxPerMinute !== undefined && this.recent(source, now) >= rule.maxPerMinute) {
      this.held.set(source, (this.held.get(source) ?? 0) + 1);
      const oldest = this.recentStamps(source, now)[0] ?? now;
      return { emit: false, waitMs: Math.max(1, Math.ceil(60_000 - (now - oldest))), reason: "cap" };
    }
    this.lastEmit.set(source, now);
    this.countMinute(source, now);
    return { emit: true, held: this.takeHeld(source) };
  }

  /** Number of records dropped by the rate rule since the last emit. */
  pendingHeld(source: SourceId): number {
    return this.held.get(source) ?? 0;
  }

  private takeHeld(source: SourceId): number {
    const n = this.held.get(source) ?? 0;
    this.held.set(source, 0);
    return n;
  }

  private recentStamps(source: SourceId, now: number): number[] {
    return (this.minute.get(source) ?? []).filter((t) => now - t < 60_000);
  }

  private recent(source: SourceId, now: number): number {
    return this.recentStamps(source, now).length;
  }

  private countMinute(source: SourceId, now: number): void {
    const list = this.recentStamps(source, now);
    list.push(now);
    this.minute.set(source, list);
  }
}
