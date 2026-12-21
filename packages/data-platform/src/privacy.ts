// © Infinitum Corporation®. All rights reserved.
/**
 * Differentially private aggregates for analytical releases (the approach of Google's
 * differential-privacy library): bounded contributions per person, Laplace noise scaled to
 * sensitivity / epsilon, and a per-dataset privacy budget that refuses further releases once
 * spent. Small groups are suppressed after noising.
 *
 * Use this for anything leaving the tenant (Exchange samples, public statistics). Internal
 * service operation uses exact numbers under policy instead.
 */
import { randomBytes } from "node:crypto";

/** Uniform (0,1) from the CSPRNG; avoids Math.random for privacy noise. */
function uniform(): number {
  const n = randomBytes(6).readUIntBE(0, 6);
  return (n + 0.5) / 2 ** 48;
}

export function laplace(scale: number): number {
  // A negative scale would mirror the noise; NaN/Infinity would poison or leak the count.
  if (!(scale >= 0) || !Number.isFinite(scale)) throw new Error("scale must be non-negative and finite");
  const u = uniform() - 0.5;
  return -scale * Math.sign(u) * Math.log(1 - 2 * Math.abs(u));
}

export class PrivacyBudget {
  private spent = new Map<string, number>();
  readonly total: number;
  constructor(totalEpsilon: number) {
    if (!(totalEpsilon > 0) || !Number.isFinite(totalEpsilon)) throw new Error("budget must be positive and finite");
    this.total = totalEpsilon;
  }
  remaining(dataset: string): number {
    // The charge tolerance can overshoot total by ~1e-12; never report a negative remainder.
    return Math.max(0, this.total - (this.spent.get(dataset) ?? 0));
  }
  charge(dataset: string, epsilon: number): void {
    if (!(epsilon > 0) || !Number.isFinite(epsilon)) throw new Error("epsilon must be positive and finite");
    if (epsilon > this.total - (this.spent.get(dataset) ?? 0) + 1e-12) throw new Error(`privacy budget exhausted for ${dataset}`);
    this.spent.set(dataset, (this.spent.get(dataset) ?? 0) + epsilon);
  }
}

export interface DpCountOptions<T> {
  dataset: string;
  budget: PrivacyBudget;
  epsilon: number;
  /** Who contributed the row; used to bound each person's influence. */
  person: (row: T) => string;
  group: (row: T) => string;
  /** Max groups one person may contribute to (default 1). */
  maxGroupsPerPerson?: number;
  /** Noisy counts below this are suppressed (default 10). */
  threshold?: number;
  /** Explicit group list. Without it, only observed groups appear, which itself leaks a little. */
  groups?: string[];
  noise?: (scale: number) => number;
}

/** Noisy count of distinct people per group. */
export function dpCountDistinct<T>(rows: T[], o: DpCountOptions<T>): Map<string, number> {
  const k = o.maxGroupsPerPerson ?? 1;
  // Validate before charging so a bad call never burns privacy budget.
  if (!Number.isInteger(k) || k < 1) throw new Error("maxGroupsPerPerson must be a positive integer");
  const threshold = o.threshold ?? 10;
  if (Number.isNaN(threshold)) throw new Error("threshold must not be NaN");
  const allowed = o.groups ? new Set(o.groups) : undefined;
  const perPerson = new Map<string, Set<string>>();
  for (const r of rows) {
    const g = o.group(r);
    // Drop out-of-list groups first so they cannot use up a person's contribution slots.
    if (allowed && !allowed.has(g)) continue;
    const p = o.person(r);
    let s = perPerson.get(p);
    if (!s) perPerson.set(p, (s = new Set()));
    if (s.size < k) s.add(g);
  }
  const counts = new Map<string, number>();
  for (const g of o.groups ?? []) counts.set(g, 0);
  for (const s of perPerson.values()) for (const g of s) counts.set(g, (counts.get(g) ?? 0) + 1);
  if (!(o.epsilon > 0) || !Number.isFinite(o.epsilon)) throw new Error("epsilon must be positive and finite");
  // Draw and validate all noise before charging: a faulty noise function must not burn budget
  // for a release that never happens. Nothing is released until the charge succeeds.
  const noise = o.noise ?? laplace;
  const scale = k / o.epsilon;
  const noisy: [string, number][] = [];
  for (const [g, c] of counts) {
    const n = noise(scale);
    // A non-finite draw would either leak an infinite count or silently drop the group.
    if (!Number.isFinite(n)) throw new Error("noise function returned a non-finite value");
    noisy.push([g, Math.round(c + n)]);
  }
  // Charge only after caller callbacks and noise succeeded.
  o.budget.charge(o.dataset, o.epsilon);
  const out = new Map<string, number>();
  for (const [g, v] of noisy) if (v >= threshold) out.set(g, v);
  return out;
}
