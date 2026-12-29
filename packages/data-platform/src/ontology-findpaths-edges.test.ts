// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type ObjectType, type OntologyObject } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { findPaths, OntologyQueryError } from "./ontology-query.ts";

function obj(type: ObjectType, id: string): OntologyObject {
  return { type, id, tenant_id: "t1", readers: [], owner: null, classification: "internal", properties: {}, source_events: [], updated_at: "2026-12-20T10:00:00Z" };
}
const v = { tenant_id: "t1", subject_id: "u1" };

function cyclic(): Ontology {
  const o = new Ontology({ registry: defaultRegistry() });
  for (const id of ["a", "b", "c", "d"]) o.upsert(obj("Dataset", id));
  // a->b->c->a cycle, plus c->d and a->d shortcut
  for (const [f, t] of [["a", "b"], ["b", "c"], ["c", "a"], ["c", "d"], ["a", "d"]]) {
    o.link({ type: "derived_from", from: `Dataset:${f}`, to: `Dataset:${t}`, tenant_id: "t1" });
  }
  o.drainChanges();
  return o;
}

test("findPaths returns no path when from equals to", () => {
  assert.deepEqual(findPaths(cyclic(), v, "Dataset:a", "Dataset:a", 4, { direction: "out" }), []);
});

test("findPaths yields only simple paths on cyclic graphs, shortest first", () => {
  const paths = findPaths(cyclic(), v, "Dataset:a", "Dataset:d", 5, { direction: "out" });
  assert.deepEqual(paths.map((p) => p.refs), [["Dataset:a", "Dataset:d"], ["Dataset:a", "Dataset:b", "Dataset:c", "Dataset:d"]]);
  for (const p of paths) assert.equal(new Set(p.refs).size, p.refs.length);
});

test("findPaths honours maxDepth and maxPaths and rejects bad depth", () => {
  const o = cyclic();
  assert.equal(findPaths(o, v, "Dataset:a", "Dataset:d", 1, { direction: "out" }).length, 1);
  assert.equal(findPaths(o, v, "Dataset:a", "Dataset:d", 5, { direction: "out", maxPaths: 1 }).length, 1);
  assert.throws(() => findPaths(o, v, "Dataset:a", "Dataset:d", 0), OntologyQueryError);
});
