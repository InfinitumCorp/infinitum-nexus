// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OntologySchemaError, defaultRegistry } from "./ontology-registry.ts";
import { MetricRegistry, defaultMetrics } from "./ontology-metrics.ts";

function fresh() {
  const schema = defaultRegistry();
  const metrics = defaultMetrics(schema);
  return { schema, snap: JSON.parse(JSON.stringify(metrics.toJSON())), metrics };
}

test("metrics fromJSON rejects non-positive or non-integer stored versions", () => {
  const { schema, snap } = fresh();
  for (const bad of [0, -1, 1.5, "2", null]) {
    const t = structuredClone(snap);
    t.metrics[0].version = bad;
    assert.throws(() => MetricRegistry.fromJSON(t, schema), OntologySchemaError, `version ${String(bad)}`);
  }
});

test("metrics fromJSON rejects null snapshots and keeps history on a valid load", () => {
  const { schema, snap, metrics } = fresh();
  assert.throws(() => MetricRegistry.fromJSON(null as never, schema), /unknown format/);
  assert.throws(() => MetricRegistry.fromJSON({} as never, schema), /unknown format/);
  const back = MetricRegistry.fromJSON(snap, schema);
  assert.deepEqual(back.history(), metrics.history());
});

test("metrics fromJSON rejects a stored metric whose object type is unknown", () => {
  const { schema, snap } = fresh();
  const t = structuredClone(snap);
  const agg = t.metrics.find((m: { kind: string }) => m.kind === "aggregate");
  agg.object_type = "NoSuchType";
  assert.throws(() => MetricRegistry.fromJSON(t, schema), OntologySchemaError);
});
