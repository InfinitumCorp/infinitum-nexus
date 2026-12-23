// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "./quality.ts";

const now = new Date("2026-12-23T12:00:00Z");

test("quality: empty dataset passes completeness, fails row_count min", () => {
  const r = runChecks("d", [], [
    { kind: "completeness", column: "a", min: 1 },
    { kind: "row_count", min: 1 },
  ], now);
  assert.equal(r.results[0].ok, true);
  assert.equal(r.results[1].ok, false);
  assert.equal(r.ok, false);
  assert.equal(r.checked_at, now.toISOString());
});

test("quality: range ignores non-numbers and honours both bounds", () => {
  const rows = [{ v: 5 }, { v: "x" }, { v: -1 }, { v: 11 }];
  const r = runChecks("d", rows, [{ kind: "range", column: "v", min: 0, max: 10 }], now);
  assert.equal(r.results[0].metric, 2);
  assert.equal(r.results[0].ok, false);
});

test("quality: freshness uses newest row and uniqueness counts duplicates", () => {
  const rows = [{ id: 1, t: "2026-12-23T10:00:00Z" }, { id: 1, t: "2026-12-20T00:00:00Z" }];
  const r = runChecks("d", rows, [
    { kind: "freshness", column: "t", maxAgeHours: 3 },
    { kind: "uniqueness", columns: ["id"] },
  ], now);
  assert.equal(r.results[0].ok, true);
  assert.equal(r.results[0].metric, 2);
  assert.equal(r.results[1].metric, 1);
  assert.equal(r.results[1].ok, false);
});
