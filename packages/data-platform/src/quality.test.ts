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
