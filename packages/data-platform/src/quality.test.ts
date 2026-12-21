// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "./quality.ts";

const now = new Date("2026-12-20T12:00:00Z");

test("freshness fails when rows have no parseable timestamps", () => {
  const r = runChecks("d", [{ t: "garbage" }, { t: null }], [{ kind: "freshness", column: "t", maxAgeHours: 1 }], now);
  assert.equal(r.ok, false);
  assert.match(r.results[0]!.message, /no parseable/);
});

test("freshness passes on empty data and on recent rows, fails on stale rows", () => {
  const f = { kind: "freshness", column: "t", maxAgeHours: 2 } as const;
  assert.equal(runChecks("d", [], [f], now).ok, true);
  assert.equal(runChecks("d", [{ t: "2026-12-20T11:00:00Z" }], [f], now).ok, true);
  assert.equal(runChecks("d", [{ t: "2026-12-20T08:00:00Z" }], [f], now).ok, false);
});

test("row_count honours min and max bounds", () => {
  const rows = [{ a: 1 }, { a: 2 }];
  assert.equal(runChecks("d", rows, [{ kind: "row_count", min: 2, max: 2 }], now).ok, true);
  assert.equal(runChecks("d", rows, [{ kind: "row_count", min: 3 }], now).ok, false);
  assert.equal(runChecks("d", rows, [{ kind: "row_count", max: 1 }], now).ok, false);
});

test("completeness treats null, undefined and empty string as missing; empty data is complete", () => {
  const c = { kind: "completeness", column: "a", min: 0.5 } as const;
  const r = runChecks("d", [{ a: 1 }, { a: "" }, { a: null }, {}], [c], now);
  assert.equal(r.results[0]!.metric, 0.25);
  assert.equal(r.ok, false);
  assert.equal(runChecks("d", [{ a: 1 }, { a: 0 }, { a: "" }], [c], now).ok, true);
  assert.equal(runChecks("d", [], [c], now).results[0]!.metric, 1);
});

test("completeness treats NaN and Invalid Date as missing", () => {
  const c = { kind: "completeness", column: "a", min: 1 } as const;
  const r = runChecks("d", [{ a: 1 }, { a: Number.NaN }, { a: new Date("x") }, { a: new Date(0) }], [c], now);
  assert.equal(r.results[0]!.metric, 0.5);
  assert.equal(r.ok, false);
});

test("uniqueness counts duplicate composite keys", () => {
  const c = { kind: "uniqueness", columns: ["a", "b"] } as const;
  assert.equal(runChecks("d", [{ a: 1, b: 1 }, { a: 1, b: 2 }], [c], now).ok, true);
  const r = runChecks("d", [{ a: 1, b: 1 }, { a: 1, b: 1 }, { a: 2, b: 1 }], [c], now);
  assert.equal(r.ok, false);
  assert.equal(r.results[0]!.metric, 1);
});

test("uniqueness handles bigint and keeps null/undefined/NaN distinct", () => {
  const c = { kind: "uniqueness", columns: ["a"] } as const;
  const distinct = [{ a: null }, {}, { a: Number.NaN }, { a: 1n }, { a: 1 }, { a: "1" }];
  assert.equal(runChecks("d", distinct, [c], now).ok, true);
  assert.equal(runChecks("d", [{ a: 1n }, { a: 1n }], [c], now).results[0]!.metric, 1);
});

test("range flags out-of-bound and non-finite numbers, ignores non-numeric values", () => {
  const c = { kind: "range", column: "v", min: 0, max: 10 } as const;
  assert.equal(runChecks("d", [{ v: 0 }, { v: 10 }, { v: "x" }, { v: null }], [c], now).ok, true);
  const r = runChecks("d", [{ v: -1 }, { v: 11 }, { v: Number.NaN }, { v: Number.POSITIVE_INFINITY }, { v: 5 }], [c], now);
  assert.equal(r.results[0]!.metric, 4);
});

test("range checks bigint values instead of letting them bypass bounds", () => {
  const c = { kind: "range", column: "v", min: 0, max: 10 } as const;
  const r = runChecks("d", [{ v: 5n }, { v: 11n }, { v: -1n }], [c], now);
  assert.equal(r.results[0]!.metric, 2);
});

test("freshness treats epoch and pre-epoch timestamps as parseable (stale), not missing", () => {
  const f = { kind: "freshness", column: "t", maxAgeHours: 1 } as const;
  const r = runChecks("d", [{ t: "1970-01-01T00:00:00Z" }], [f], now);
  assert.equal(r.ok, false);
  assert.match(r.results[0]!.message, /is .*h old/);
  assert.ok(Number.isFinite(r.results[0]!.metric));
  assert.match(runChecks("d", [{ t: "1960-01-01T00:00:00Z" }], [f], now).results[0]!.message, /h old/);
});

test("freshness accepts epoch-ms numbers and Date objects, rejects non-finite numbers", () => {
  const f = { kind: "freshness", column: "t", maxAgeHours: 2 } as const;
  const recent = Date.parse("2026-12-20T11:00:00Z");
  assert.equal(runChecks("d", [{ t: recent }], [f], now).ok, true);
  assert.equal(runChecks("d", [{ t: new Date(recent) }], [f], now).ok, true);
  assert.equal(runChecks("d", [{ t: Date.parse("2026-12-20T08:00:00Z") }], [f], now).ok, false);
  assert.match(runChecks("d", [{ t: Number.NaN }, { t: new Date("x") }], [f], now).results[0]!.message, /no parseable/);
});

test("range with a NaN bound fails instead of silently passing", () => {
  const rows = [{ n: 5 }, { n: 1e9 }];
  for (const c of [{ min: NaN }, { max: NaN }]) {
    const r = runChecks("d", rows, [{ kind: "range", column: "n", ...c }]);
    assert.equal(r.ok, false);
  }
});

test("uniqueness does not throw on bigint nested inside array/object values", () => {
  const c = { kind: "uniqueness", columns: ["a"] } as const;
  const rows = [{ a: [1n] }, { a: [1n] }, { a: { x: 2n } }];
  const r = runChecks("d", rows, [c]);
  assert.equal(r.results[0]!.metric, 1);
});

test("uniqueness with no columns fails as misconfigured instead of counting every row as a duplicate", () => {
  const r = runChecks("d", [{ a: 1 }, { a: 2 }], [{ kind: "uniqueness", columns: [] }]);
  assert.equal(r.ok, false);
  assert.match(r.results[0]!.message, /no columns/);
});

test("freshness treats bigint epoch-ms timestamps as times, not date strings", () => {
  const recent = BigInt(now.getTime() - 3_600_000);
  const f = { kind: "freshness", column: "t", maxAgeHours: 2 } as const;
  assert.equal(runChecks("d", [{ t: recent }], [f], now).ok, true);
  assert.equal(runChecks("d", [{ t: 5n }], [f], now).ok, false);
});

test("uniqueness does not throw on circular values", () => {
  const a: Record<string, unknown> = {};
  a.self = a;
  const r = runChecks("d", [{ a }, { a: 1 }], [{ kind: "uniqueness", columns: ["a"] }]);
  assert.equal(r.results[0]!.ok, true);
});

test("uniqueness distinguishes different Maps and Sets", () => {
  const u = { kind: "uniqueness", columns: ["a"] } as const;
  assert.equal(runChecks("d", [{ a: new Set([1]) }, { a: new Set([2]) }], [u]).ok, true);
  assert.equal(runChecks("d", [{ a: new Map([[1, 2]]) }, { a: new Map([[1, 3]]) }], [u]).ok, true);
  assert.equal(runChecks("d", [{ a: new Set([1]) }, { a: new Set([1]) }], [u]).ok, false);
});

test("uniqueness distinguishes nested NaN/Infinity/invalid Date from null", () => {
  const u = { kind: "uniqueness", columns: ["a"] } as const;
  assert.equal(runChecks("d", [{ a: [null] }, { a: [Number.NaN] }, { a: [Number.POSITIVE_INFINITY] }, { a: [new Date("x")] }], [u]).ok, true);
  assert.equal(runChecks("d", [{ a: [Number.NaN] }, { a: [Number.NaN] }], [u]).ok, false);
});

test("NaN thresholds fail completeness, row_count and freshness instead of passing", () => {
  const now = new Date("2026-01-02T00:00:00Z");
  const rows = [{ a: 1, t: "2026-01-01T23:00:00Z" }];
  assert.equal(runChecks("d", rows, [{ kind: "completeness", column: "a", min: Number.NaN }], now).ok, false);
  assert.equal(runChecks("d", rows, [{ kind: "row_count", min: Number.NaN }], now).ok, false);
  assert.equal(runChecks("d", rows, [{ kind: "row_count", max: Number.NaN }], now).ok, false);
  assert.equal(runChecks("d", rows, [{ kind: "freshness", column: "t", maxAgeHours: Number.NaN }], now).ok, false);
});

test("freshness treats an overflowing bigint timestamp as unparseable, not infinitely new", () => {
  const now = new Date("2026-01-02T00:00:00Z");
  const r = runChecks("d", [{ t: 10n ** 400n }], [{ kind: "freshness", column: "t", maxAgeHours: 1 }], now);
  assert.equal(r.ok, false);
});

test("range check counts NaN/Infinity values as out of range, even with no bounds", () => {
  const rows = [{ v: 1 }, { v: Number.NaN }, { v: Number.POSITIVE_INFINITY }, { v: Number.NEGATIVE_INFINITY }];
  const bounded = runChecks("d", rows, [{ kind: "range", column: "v", min: 0, max: 10 }], now).results[0]!;
  assert.equal(bounded.metric, 3);
  assert.equal(bounded.ok, false);
  const unbounded = runChecks("d", rows, [{ kind: "range", column: "v" }], now).results[0]!;
  assert.equal(unbounded.metric, 3);
});

test("an Invalid Date `now` does not throw and fails freshness checks", () => {
  const r = runChecks("d", [{ t: now }], [{ kind: "freshness", column: "t", maxAgeHours: 1 }, { kind: "row_count", min: 1 }], new Date(Number.NaN));
  assert.equal(r.results[0]!.ok, false);
  assert.equal(r.results[1]!.ok, true);
  assert.ok(!Number.isNaN(Date.parse(r.checked_at)));
});

test("uniqueness treats -0 and 0 as the same value but keeps them distinct from NaN", () => {
  const u = { kind: "uniqueness" as const, columns: ["a"] };
  assert.equal(runChecks("d", [{ a: 0 }, { a: -0 }], [u], now).results[0]!.metric, 1);
  assert.equal(runChecks("d", [{ a: 0 }, { a: Number.NaN }], [u], now).ok, true);
});

test("uniqueness keeps nested bigint/NaN/invalid Date distinct from look-alike strings", () => {
  const u = { kind: "uniqueness", columns: ["a"] } as const;
  const rows = [{ a: [1n] }, { a: ["b1"] }, { a: [Number.NaN] }, { a: ["nNaN"] }, { a: [new Date("x")] }, { a: ["dNaN"] }];
  assert.equal(runChecks("d", rows, [u]).ok, true);
});

test("uniqueness keeps Map/Set distinct from look-alike arrays", () => {
  const u = { kind: "uniqueness", columns: ["a"] } as const;
  const rows = [{ a: new Set([1]) }, { a: ["Set", [1]] }, { a: new Map([[1, 2]]) }, { a: ["Map", [[1, 2]]] }];
  assert.equal(runChecks("d", rows, [u]).ok, true);
  assert.equal(runChecks("d", [{ a: new Set([1]) }, { a: new Set([1]) }], [u]).ok, false);
});

test("uniqueness keeps nested valid Dates distinct from their ISO strings", () => {
  const u = { kind: "uniqueness", columns: ["a"] } as const;
  const d = new Date(0);
  assert.equal(runChecks("d", [{ a: [d] }, { a: [d.toISOString()] }], [u]).ok, true);
  assert.equal(runChecks("d", [{ a: [d] }, { a: [new Date(0)] }], [u]).ok, false);
});

test("uniqueness keeps nested undefined distinct from null in arrays", () => {
  const u = { kind: "uniqueness", columns: ["a"] } as const;
  assert.equal(runChecks("d", [{ a: [undefined] }, { a: [null] }], [u]).ok, true);
  assert.equal(runChecks("d", [{ a: [undefined] }, { a: [undefined] }], [u]).ok, false);
});

test("uniqueness tells structurally different circular values apart but still matches equal ones", () => {
  const mk = (n: number) => { const o: Record<string, unknown> = { n }; o.self = o; return o; };
  const r = runChecks("d", [{ a: mk(1) }, { a: mk(2) }, { a: mk(1) }], [{ kind: "uniqueness", columns: ["a"] }]);
  assert.equal(r.results[0]!.metric, 1);
});

test("uniqueness keeps undefined object properties distinct from missing ones", () => {
  const u = { kind: "uniqueness", columns: ["a"] } as const;
  assert.equal(runChecks("d", [{ a: { x: undefined } }, { a: {} }], [u]).ok, true);
  assert.equal(runChecks("d", [{ a: { x: undefined } }, { a: { x: undefined } }], [u]).ok, false);
});

test("completeness and uniqueness ignore inherited Object.prototype members", () => {
  const rows = [{ id: 1 }, { id: 2 }];
  const comp = runChecks("d", rows, [{ kind: "completeness", column: "constructor", min: 1 }]);
  assert.equal(comp.results[0].ok, false);
  assert.equal(comp.results[0].metric, 0);
  const uniq = runChecks("d", [{ constructor: "a" }, { constructor: "b" }, {}], [{ kind: "uniqueness", columns: ["constructor"] }]);
  assert.equal(uniq.results[0].ok, true);
});

test("range and freshness ignore inherited properties", () => {
  const inheritedRow = Object.create({ v: 100, t: now.getTime() - 1000 * 3_600_000 }) as Record<string, unknown>;
  const range = runChecks("d", [inheritedRow], [{ kind: "range", column: "v", max: 10 }]);
  assert.equal(range.results[0].ok, true);
  assert.equal(range.results[0].metric, 0);
  const fresh = runChecks("d", [inheritedRow], [{ kind: "freshness", column: "t", maxAgeHours: 1 }], now);
  assert.equal(fresh.results[0].ok, false);
  assert.match(fresh.results[0].message, /no parseable t timestamps/);
});
