import { test } from "node:test";
import assert from "node:assert/strict";
import { findObjects } from "./ontology-query.ts";

const mk = (id: string, props: Record<string, unknown>) => ({ type: "Device", id, properties: props, tenant_id: "t1" });
const rows = [mk("a", { n: 2, name: "Alpha" }), mk("b", {}), mk("c", { n: 1, name: "beta" }), mk("d", { n: 3 })];
const ont = { all: () => rows, canRead: () => true } as never;
const viewer = { tenant_id: "t1" } as never;
const ids = (r: { objects: { id: string }[] }) => r.objects.map((o) => o.id);

test("findObjects: nulls sort last in both directions", () => {
  assert.deepEqual(ids(findObjects(ont, viewer, { orderBy: "n" })), ["c", "a", "d", "b"]);
  assert.deepEqual(ids(findObjects(ont, viewer, { orderBy: "-n" })), ["d", "a", "c", "b"]);
});

test("findObjects: contains is case-insensitive and exists distinguishes missing values", () => {
  assert.deepEqual(ids(findObjects(ont, viewer, { where: [{ property: "name", op: "contains", value: "ALPHA" }] })), ["a"]);
  assert.deepEqual(ids(findObjects(ont, viewer, { where: [{ property: "n", op: "exists", value: false }] })), ["b"]);
  assert.equal(findObjects(ont, viewer, { where: [{ property: "n", op: "exists", value: true }] }).total, 3);
});
