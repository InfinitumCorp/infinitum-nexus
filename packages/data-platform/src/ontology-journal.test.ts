import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, OBJECT_TYPES, type OntologyObject } from "./ontology.ts";

const mk = (over: Partial<OntologyObject> = {}): OntologyObject => ({
  type: OBJECT_TYPES[0],
  id: "a1",
  tenant_id: "t1",
  readers: [],
  owner: "u1",
  classification: "internal" as OntologyObject["classification"],
  properties: {},
  source_events: [],
  updated_at: "2026-12-23T00:00:00Z",
  ...over,
});

test("drainChanges returns journaled upserts once and then clears", () => {
  const o = new Ontology();
  o.upsert(mk());
  o.upsert(mk({ id: "a2" }));
  assert.equal(o.drainChanges().length, 2);
  assert.deepEqual(o.drainChanges(), []);
});

test("canRead enforces tenant, owner and reader lists", () => {
  const o = new Ontology();
  const obj = mk({ readers: ["u2"] });
  assert.equal(o.canRead({ tenant_id: "t1", subject_id: "u1" }, obj), true);
  assert.equal(o.canRead({ tenant_id: "t1", subject_id: "u2" }, obj), true);
  assert.equal(o.canRead({ tenant_id: "t1", subject_id: "u3" }, obj), false);
  assert.equal(o.canRead({ tenant_id: "t2", subject_id: "u1" }, obj), false);
});

test("upsert merges source_events without duplicates and canRead denies other tenants", () => {
  const o = new Ontology();
  o.upsert(mk({ source_events: ["e1"] }));
  const merged = o.upsert(mk({ source_events: ["e1", "e2"] }));
  assert.deepEqual(merged.source_events, ["e1", "e2"]);
  assert.equal(o.canRead({ tenant_id: "t2", subject_id: "u1" } as never, merged), false);
  assert.equal(o.canRead({ tenant_id: "t1", subject_id: "u1" } as never, merged), true);
});
