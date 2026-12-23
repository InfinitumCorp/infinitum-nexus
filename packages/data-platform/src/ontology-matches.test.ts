import { test } from "node:test";
import assert from "node:assert/strict";
import { matches } from "./ontology-query.ts";

const obj = { type: "Workflow", id: "w1", properties: { name: "Daily Sync", n: 5 } } as never;

test("matches: contains is case-insensitive and string-only", () => {
  assert.equal(matches(obj, { property: "name", op: "contains", value: "sync" } as never), true);
  assert.equal(matches(obj, { property: "n", op: "contains", value: "5" } as never), false);
});

test("matches: range ops require same-typed values", () => {
  assert.equal(matches(obj, { property: "n", op: "gt", value: 4 } as never), true);
  assert.equal(matches(obj, { property: "n", op: "lte", value: 4 } as never), false);
  assert.equal(matches(obj, { property: "n", op: "gt", value: "4" } as never), false);
});

test("matches: exists and missing properties", () => {
  assert.equal(matches(obj, { property: "missing", op: "exists", value: false } as never), true);
  assert.equal(matches(obj, { property: "n", op: "exists", value: true } as never), true);
  assert.equal(matches(obj, { property: "missing", op: "lt", value: 1 } as never), false);
});
