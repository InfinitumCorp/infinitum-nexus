// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { runChecks, type Check } from "./quality.ts";

test("freshness fails when no row has a parseable timestamp", () => {
  const r = runChecks("d", [{ ts: "garbage" }, { ts: null }], [{ kind: "freshness", column: "ts", maxAgeHours: 1 }]);
  assert.equal(r.ok, false);
  assert.match(r.results[0]!.message, /no parseable/);
});

test("freshness still passes for empty datasets and fresh rows", () => {
  const now = new Date("2027-01-02T00:00:00Z");
  assert.equal(runChecks("d", [], [{ kind: "freshness", column: "ts", maxAgeHours: 1 }], now).ok, true);
  assert.equal(runChecks("d", [{ ts: "2027-01-01T23:30:00Z" }], [{ kind: "freshness", column: "ts", maxAgeHours: 1 }], now).ok, true);
});

test("unknown check kinds fail closed", () => {
  const r = runChecks("d", [{ a: 1 }], [{ kind: "bogus" } as unknown as Check]);
  assert.equal(r.ok, false);
  assert.match(r.results[0]!.message, /unknown check kind bogus/);
});
