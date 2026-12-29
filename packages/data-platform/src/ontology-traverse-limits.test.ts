// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type ObjectType, type OntologyObject } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { traverse, OntologyQueryError } from "./ontology-query.ts";

function obj(type: ObjectType, id: string, tenant = "t1"): OntologyObject {
  return { type, id, tenant_id: tenant, readers: [], owner: null, classification: "internal", properties: {}, source_events: [], updated_at: "2026-12-20T10:00:00Z" };
}
const v = { tenant_id: "t1", subject_id: "u1" };

// chain: d3 -> d2 -> d1 -> d0 (derived_from points at the upstream)
function chain(): Ontology {
  const o = new Ontology({ registry: defaultRegistry() });
  for (const id of ["d0", "d1", "d2", "d3"]) o.upsert(obj("Dataset", id));
  for (let i = 1; i <= 3; i++) o.link({ type: "derived_from", from: `Dataset:d${i}`, to: `Dataset:d${i - 1}`, tenant_id: "t1" });
  o.drainChanges();
  return o;
}

test("traverse honours depth and records the hop depth of each hit", () => {
  const o = chain();
  const hits = traverse(o, v, "Dataset:d3", 2, { direction: "out" });
  assert.deepEqual(hits.map((h) => [h.object.id, h.depth]), [["d2", 1], ["d1", 2]]);
});

test("traverse direction and limit restrict the result", () => {
  const o = chain();
  assert.deepEqual(traverse(o, v, "Dataset:d3", 3, { direction: "in" }), []);
  assert.equal(traverse(o, v, "Dataset:d0", 3, { direction: "in" }).length, 3);
  assert.equal(traverse(o, v, "Dataset:d3", 3, { limit: 1 }).length, 1);
});

test("traverse rejects invalid depth and never crosses tenants", () => {
  const o = chain();
  assert.throws(() => traverse(o, v, "Dataset:d3", 0), OntologyQueryError);
  assert.throws(() => traverse(o, v, "Dataset:d3", 1.5), OntologyQueryError);
  assert.deepEqual(traverse(o, { tenant_id: "t2", subject_id: "u1" }, "Dataset:d3", 3), []);
});
