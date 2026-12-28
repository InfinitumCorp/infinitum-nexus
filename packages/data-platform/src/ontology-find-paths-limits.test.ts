// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type ObjectType, type OntologyObject } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { findPaths } from "./ontology-query.ts";

function obj(type: ObjectType, id: string): OntologyObject {
  return { type, id, tenant_id: "t1", readers: [], owner: null, classification: "internal", properties: {}, source_events: [], updated_at: "2026-12-20T10:00:00Z" };
}
const v = { tenant_id: "t1", subject_id: "u1" };

function diamond(): Ontology {
  const o = new Ontology({ registry: defaultRegistry() });
  for (const id of ["a", "m1", "m2", "m3", "z"]) o.upsert(obj("Dataset", id));
  for (const m of ["m1", "m2", "m3"]) {
    o.link({ type: "derived_from", from: `Dataset:${m}`, to: "Dataset:a", tenant_id: "t1" });
    o.link({ type: "derived_from", from: "Dataset:z", to: `Dataset:${m}`, tenant_id: "t1" });
  }
  o.drainChanges();
  return o;
}

test("findPaths returns every simple path and honours maxPaths", () => {
  const o = diamond();
  assert.equal(findPaths(o, v, "Dataset:z", "Dataset:a", 2).length, 3);
  assert.equal(findPaths(o, v, "Dataset:z", "Dataset:a", 2, { maxPaths: 2 }).length, 2);
  assert.equal(findPaths(o, v, "Dataset:z", "Dataset:a", 2, { maxPaths: 0 }).length, 1);
});

test("findPaths yields nothing when depth is too small or endpoints are equal", () => {
  const o = diamond();
  assert.deepEqual(findPaths(o, v, "Dataset:z", "Dataset:a", 1), []);
  assert.deepEqual(findPaths(o, v, "Dataset:a", "Dataset:a", 3), []);
});
