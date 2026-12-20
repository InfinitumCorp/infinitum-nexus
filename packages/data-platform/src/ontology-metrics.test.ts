// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type OntologyObject, type ObjectType } from "./ontology.ts";
import { OntologySchemaError, defaultRegistry } from "./ontology-registry.ts";
import { MetricRegistry, defaultMetrics } from "./ontology-metrics.ts";

const fixedClock = () => {
  let t = Date.parse("2026-12-20T10:00:00Z");
  return () => new Date((t += 1000));
};

function obj(type: ObjectType, id: string, properties: OntologyObject["properties"], extra: Partial<OntologyObject> = {}): OntologyObject {
  return { type, id, tenant_id: "t1", readers: [], owner: "u1", classification: "internal", properties, source_events: [], updated_at: "2026-12-20T10:00:00Z", ...extra };
}

const u1 = { tenant_id: "t1", subject_id: "u1" };
const u2 = { tenant_id: "t1", subject_id: "u2" };

function seeded() {
  const schema = defaultRegistry({ clock: fixedClock() });
  const o = new Ontology({ registry: schema });
  o.upsert(obj("File", "f1", { size_bytes: 1048576, media_type: "image/png" }));
  o.upsert(obj("File", "f2", { size_bytes: 3145728, media_type: "image/png" }));
  o.upsert(obj("File", "f3", { size_bytes: null, media_type: "text/plain" }));
  o.upsert(obj("File", "f4", { size_bytes: 500, media_type: "text/plain" }, { owner: "u2" }));
  o.upsert(obj("File", "other", { size_bytes: 9 }, { tenant_id: "t2" }));
  o.upsert(obj("Workflow", "w1", { status: "succeeded" }));
  o.upsert(obj("Workflow", "w2", { status: "failed" }));
  o.upsert(obj("Workflow", "w3", { status: "failed" }));
  o.upsert(obj("Workflow", "w4", { status: "running" }));
  o.upsert(obj("RevenueAllocation", "r1", { amount_minor: 150, currency: "EUR" }));
  o.upsert(obj("RevenueAllocation", "r2", { amount_minor: 50, currency: "EUR" }));
  o.upsert(obj("RevenueAllocation", "r3", { amount_minor: 700, currency: "USD" }));
  return { schema, o, metrics: defaultMetrics(schema, { clock: fixedClock() }) };
}

test("aggregate metrics are computed over the viewer's readable objects only", () => {
  const { o, metrics } = seeded();
  assert.deepEqual(metrics.compute(o, u1, "file_count").rows, [{ group: {}, value: 3, count: 3 }]);
  assert.equal(metrics.compute(o, u1, "storage_bytes").rows[0].value, 4194304);
  // u2 sees only its own file; t2's file never counts for t1.
  assert.deepEqual(metrics.compute(o, u2, "storage_bytes").rows, [{ group: {}, value: 500, count: 1 }]);
  // Nothing readable: count 0, sum 0.
  assert.deepEqual(metrics.compute(o, { tenant_id: "t9", subject_id: "x" }, "storage_bytes").rows, [{ group: {}, value: 0, count: 0 }]);
});

test("group-by over a governed metric and narrowing with where", () => {
  const { o, metrics } = seeded();
  const byType = metrics.compute(o, u1, "storage_bytes", { group_by: ["media_type"] });
  assert.deepEqual(byType.group_by, ["media_type"]);
  assert.deepEqual(byType.rows, [
    { group: { media_type: "image/png" }, value: 4194304, count: 2 },
    { group: { media_type: "text/plain" }, value: 0, count: 1 },
  ]);
  const rev = metrics.compute(o, u1, "revenue_allocated_minor", { group_by: ["currency"] });
  assert.deepEqual(rev.rows.map((r) => [r.group.currency, r.value]), [["EUR", 200], ["USD", 700]]);
  const big = metrics.compute(o, u1, "file_count", { where: [{ property: "size_bytes", op: "gt", value: 2000000 }] });
  assert.equal(big.rows[0].value, 1);
  assert.throws(() => metrics.compute(o, u1, "file_count", { group_by: ["nope"] }), OntologySchemaError);
  assert.throws(() => metrics.compute(o, u1, "file_count", { where: [{ property: "media_type", op: "in", value: "x" }] }), OntologySchemaError);
  assert.throws(() => metrics.compute(o, u1, "no_such_metric"), /unknown metric/);
});

test("ratio metrics divide two governed metrics, null on empty denominators", () => {
  const { o, metrics } = seeded();
  const rate = metrics.compute(o, u1, "workflow_failure_rate");
  assert.equal(rate.rows[0].value, 2 / 3);
  assert.equal(rate.unit, "ratio");
  assert.equal(metrics.compute(o, u1, "avg_file_size_bytes").rows[0].value, 4194304 / 3);
  assert.equal(metrics.compute(o, { tenant_id: "t9", subject_id: "x" }, "workflow_failure_rate").rows[0].value, null);
});

test("derived attributes compute per object and can be aggregated", () => {
  const { schema, o, metrics } = seeded();
  assert.equal(metrics.valueOf(o.raw("File", "f2", "t1")!, "size_mib"), 3);
  assert.equal(metrics.valueOf(o.raw("File", "f3", "t1")!, "size_mib"), null);
  metrics.define({ kind: "aggregate", name: "max_file_mib", description: "Largest file in MiB.", object_type: "File", aggregation: "max", property: "size_mib" });
  assert.equal(metrics.compute(o, u1, "max_file_mib").rows[0].value, 3);
  const bad = new MetricRegistry(schema);
  assert.throws(
    () => bad.defineDerived({ object_type: "File", name: "x", description: "d", expr: { op: "add", args: [{ prop: "media_type" }, { prop: "missing" }] } }),
    (e: unknown) => e instanceof OntologySchemaError && e.problems.length === 2,
  );
  assert.throws(() => bad.defineDerived({ object_type: "File", name: "size_bytes", description: "d", expr: { lit: 1 } }), /clashes/);
  // Division by zero yields null instead of Infinity.
  bad.defineDerived({ object_type: "File", name: "inv", description: "d", expr: { op: "div", args: [{ lit: 1 }, { prop: "size_bytes" }] } });
  assert.equal(bad.valueOf(obj("File", "z", { size_bytes: 0 }), "inv"), null);
});

test("metric definitions are validated against the schema registry", () => {
  const { schema } = seeded();
  const m = new MetricRegistry(schema);
  const problems = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      assert.ok(e instanceof OntologySchemaError);
      return e.problems;
    }
    assert.fail("expected OntologySchemaError");
  };
  assert.deepEqual(problems(() => m.define({ kind: "aggregate", name: "s", description: "d", object_type: "File", aggregation: "sum", property: "media_type" })), [
    "sum needs a numeric property; media_type is string",
  ]);
  assert.ok(problems(() => m.define({ kind: "aggregate", name: "Bad Name", description: "", object_type: "File", aggregation: "count", property: "id" })).length >= 3);
  assert.deepEqual(problems(() => m.define({ kind: "ratio", name: "r", description: "d", numerator: "a", denominator: "b" })), [
    'numerator "a" is not a registered metric',
    'denominator "b" is not a registered metric',
  ]);
  assert.match(problems(() => m.define({ kind: "aggregate", name: "w", description: "d", object_type: "Workflow", aggregation: "count", filters: [{ property: "status", op: "gt", value: "a" }] }))[0], /not ordered/);
});

test("changed definitions bump the version; unchanged ones do not; history is append-only", () => {
  const { schema } = seeded();
  const m = new MetricRegistry(schema, { clock: fixedClock() });
  const spec = { kind: "aggregate", name: "files", description: "Files.", object_type: "File", aggregation: "count" } as const;
  assert.equal(m.define(spec).version, 1);
  assert.equal(m.define(spec).version, 1);
  assert.equal(m.define({ ...spec, description: "All files." }).version, 2);
  const h = m.history();
  assert.deepEqual(h.map((c) => [c.name, c.from_version, c.to_version]), [["files", null, 1], ["files", 1, 2]]);
  h.pop();
  assert.equal(m.history().length, 2);
  m.define({ kind: "aggregate", name: "pngs", description: "PNG files.", object_type: "File", aggregation: "count", filters: [{ property: "media_type", op: "eq", value: "image/png" }] });
  m.define({ kind: "ratio", name: "png_share", description: "Share of PNGs.", numerator: "pngs", denominator: "files" });
  assert.throws(() => m.define({ kind: "ratio", name: "files", description: "x", numerator: "pngs", denominator: "png_share" }), OntologySchemaError);
});

test("metric registry round-trips through JSON and re-validates on load", () => {
  const { schema, o, metrics } = seeded();
  const snap = JSON.parse(JSON.stringify(metrics.toJSON()));
  const back = MetricRegistry.fromJSON(snap, schema);
  assert.deepEqual(back.toJSON(), metrics.toJSON());
  assert.deepEqual(back.compute(o, u1, "workflow_failure_rate"), metrics.compute(o, u1, "workflow_failure_rate"));
  assert.equal(back.compute(o, u1, "storage_bytes", { group_by: ["media_type"] }).rows.length, 2);
  const tampered = structuredClone(snap);
  tampered.metrics.find((x: { name: string }) => x.name === "storage_bytes").property = "media_type";
  assert.throws(() => MetricRegistry.fromJSON(tampered, schema), /invalid stored metric storage_bytes/);
  assert.throws(() => MetricRegistry.fromJSON({ ...snap, format: "v0" }, schema), /unknown format/);
});
