// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type OntologyObject } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { defaultMetrics } from "./ontology-metrics.ts";

function file(id: string, tenant_id: string, size_bytes: number): OntologyObject {
  return { type: "File", id, tenant_id, readers: [], owner: "u1", classification: "internal", properties: { size_bytes, media_type: "text/plain" }, source_events: [], updated_at: "2026-12-28T00:00:00Z" };
}

test("compute rejects unknown metrics and undeclared group_by / filter properties", () => {
  const schema = defaultRegistry();
  const o = new Ontology({ registry: schema });
  const metrics = defaultMetrics(schema);
  const v = { tenant_id: "t1", subject_id: "u1" };
  assert.throws(() => metrics.compute(o, v, "no_such_metric"), /cannot compute metric/);
  assert.throws(() => metrics.compute(o, v, "storage_bytes", { group_by: ["nope"] }), /not a declared property/);
  assert.throws(() => metrics.compute(o, v, "storage_bytes", { where: [{ property: "nope", op: "eq", value: 1 }] }), /cannot compute metric storage_bytes/);
});

test("compute never aggregates across tenants", () => {
  const schema = defaultRegistry();
  const o = new Ontology({ registry: schema });
  o.upsert(file("a", "t1", 10));
  o.upsert(file("b", "t2", 1000));
  const metrics = defaultMetrics(schema);
  const r = metrics.compute(o, { tenant_id: "t1", subject_id: "u1" }, "storage_bytes");
  assert.equal(r.rows[0].value, 10);
  assert.equal(r.rows[0].count, 1);
});
