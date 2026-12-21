// © Infinitum Corporation®. All rights reserved.
/**
 * "Unit tests for data", after AWS Deequ: declarative checks that run over a dataset and
 * produce metrics plus pass/fail results. The pipeline runs them on every curated rebuild
 * and records the outcome in the catalog.
 */
import type { Row } from "./table.ts";

export type Check =
  | { kind: "completeness"; column: string; min: number }
  | { kind: "uniqueness"; columns: string[] }
  | { kind: "range"; column: string; min?: number; max?: number }
  | { kind: "freshness"; column: string; maxAgeHours: number }
  | { kind: "row_count"; min?: number; max?: number };

export interface CheckResult {
  check: Check;
  ok: boolean;
  metric: number;
  message: string;
}

export interface QualityReport {
  dataset: string;
  rows: number;
  ok: boolean;
  checked_at: string;
  results: CheckResult[];
}

/** Epoch-ms timestamps (numbers) and Date objects are valid; strings go through Date.parse. */
function toTime(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : Number.NaN;
  if (typeof v === "bigint") { const n = Number(v); return Number.isFinite(n) ? n : Number.NaN; } // String(5n) would parse as a year; huge bigints overflow to Infinity
  return Date.parse(String(v ?? ""));
}

/** Type-tagged key part: JSON.stringify throws on bigint and collapses undefined/NaN/Infinity into null. */
function keyPart(v: unknown): string {
  if (v === undefined) return "u";
  if (typeof v === "bigint") return `b${v}`;
  if (typeof v === "number") return `n${Object.is(v, -0) ? 0 : v}`;
  if (v instanceof Date) return `d${v.getTime()}`;
  // Nested bigints (e.g. inside arrays/objects) would make JSON.stringify throw, so tag them.
  try {
    // Nested NaN/Infinity/invalid Dates would otherwise serialize as null, colliding with real nulls.
    const ancestors: unknown[] = [];
    const replacer = function (this: any, k: string, x: unknown): unknown {
      const raw = this[k];
      // Track the ancestor chain so cycles serialize as a marker instead of throwing (and all collapsing to "[object Object]").
      while (ancestors.length && ancestors[ancestors.length - 1] !== this) ancestors.pop();
      if (typeof x === "object" && x !== null) {
        if (ancestors.includes(x)) return { $cycle: 1 };
        ancestors.push(x);
      }
      if (raw === undefined && k !== "") return { $undef: 1 }; // array holes/undefined would serialize as null; undefined object props would be dropped (so {a: undefined} collided with {})
      if (typeof x === "bigint") return { $big: String(x) }; // tagged object so it cannot collide with a plain string like "b1"
      if (typeof raw === "number" && !Number.isFinite(raw)) return { $num: String(raw) };
      if (raw instanceof Date) return { $date: Number.isNaN(raw.getTime()) ? "invalid" : raw.getTime() }; // valid Dates would otherwise become ISO strings, colliding with equal strings
      return x instanceof Map ? { $map: [...x] } : x instanceof Set ? { $set: [...x] } : x; // tagged objects so they cannot collide with look-alike arrays
    };
    return `j${JSON.stringify(v, replacer) ?? String(v)}`;
  } catch {
    // A throwing toJSON: fall back to the string form rather than crash the run.
    return `s${String(v)}`;
  }
}

/** Own-property lookup: a missing column named e.g. "constructor" must not resolve to Object.prototype members. */
function cell(r: Row, col: string): unknown {
  return Object.hasOwn(r, col) ? r[col] : undefined;
}

function present(v: unknown): boolean {
  if (typeof v === "number") return !Number.isNaN(v); // NaN is a missing numeric value
  if (v instanceof Date) return !Number.isNaN(v.getTime()); // Invalid Date carries no value
  return v !== null && v !== undefined && v !== "";
}

export function runChecks(dataset: string, rows: Row[], checks: Check[], now: Date = new Date()): QualityReport {
  // An Invalid Date `now` makes toISOString throw; freshness checks fail on it (NaN age) and the stamp falls back to wall-clock.
  const results: CheckResult[] = [];
  for (const c of checks) {
    switch (c.kind) {
      case "completeness": {
        const metric = rows.length ? rows.filter((r) => present(cell(r, c.column))).length / rows.length : 1;
        results.push({ check: c, ok: metric >= c.min, metric, message: `${c.column} complete ${(metric * 100).toFixed(1)}%` });
        break;
      }
      case "uniqueness": {
        // With no columns every row keys to "[]", so all rows would be reported as duplicates.
        if (c.columns.length === 0) {
          results.push({ check: c, ok: false, metric: Number.NaN, message: "uniqueness check has no columns" });
          break;
        }
        const keys = rows.map((r) => JSON.stringify(c.columns.map((col) => keyPart(cell(r, col)))));
        const dupes = keys.length - new Set(keys).size;
        results.push({ check: c, ok: dupes === 0, metric: dupes, message: `${dupes} duplicate ${c.columns.join("+")}` });
        break;
      }
      case "range": {
        // A NaN bound makes every comparison false, which would silently pass all values.
        if (Number.isNaN(c.min) || Number.isNaN(c.max)) {
          results.push({ check: c, ok: false, metric: Number.NaN, message: `${c.column} range has a NaN bound` });
          break;
        }
        const bad = rows.filter((r) => {
          const v = cell(r, c.column);
          if (typeof v !== "number" && typeof v !== "bigint") return false;
          if (typeof v === "number" && !Number.isFinite(v)) return true; // NaN/Infinity can never satisfy a bound
          return (c.min !== undefined && v < c.min) || (c.max !== undefined && v > c.max);
        }).length;
        results.push({ check: c, ok: bad === 0, metric: bad, message: `${bad} ${c.column} values out of range` });
        break;
      }
      case "freshness": {
        let newest = Number.NEGATIVE_INFINITY;
        for (const r of rows) {
          const t = toTime(cell(r, c.column));
          if (!Number.isNaN(t) && t > newest) newest = t;
        }
        if (rows.length && newest === Number.NEGATIVE_INFINITY) {
          // Rows exist but none carries a parseable timestamp: freshness cannot be shown, so fail.
          results.push({ check: c, ok: false, metric: Number.POSITIVE_INFINITY, message: `no parseable ${c.column} timestamps` });
          break;
        }
        const ageH = rows.length ? (now.getTime() - newest) / 3_600_000 : 0;
        results.push({ check: c, ok: ageH <= c.maxAgeHours, metric: ageH, message: `newest ${c.column} is ${ageH.toFixed(1)}h old` });
        break;
      }
      case "row_count": {
        const n = rows.length;
        const ok = (c.min === undefined || n >= c.min) && (c.max === undefined || n <= c.max);
        results.push({ check: c, ok, metric: n, message: `${n} rows` });
        break;
      }
    }
  }
  return { dataset, rows: rows.length, ok: results.every((r) => r.ok), checked_at: (Number.isNaN(now.getTime()) ? new Date() : now).toISOString(), results };
}
