import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_DEPTH, MAX_LIMIT, MAX_PATHS, QUERY_FILTER_OPS } from "./ontology-query.ts";

test("query limits are positive bounded integers", () => {
  for (const n of [MAX_DEPTH, MAX_LIMIT, MAX_PATHS]) {
    assert.ok(Number.isInteger(n) && n > 0);
  }
  assert.equal(MAX_DEPTH, 6);
  assert.equal(MAX_PATHS, 100);
});

test("QUERY_FILTER_OPS has unique, expected operators", () => {
  assert.equal(new Set(QUERY_FILTER_OPS).size, QUERY_FILTER_OPS.length);
  for (const op of ["eq", "ne", "lt", "lte", "gt", "gte", "in", "contains", "exists"]) {
    assert.ok(QUERY_FILTER_OPS.includes(op as never), op);
  }
});
