import { test } from "node:test";
import assert from "node:assert";
import { Ontology } from "./ontology-enhanced.ts";
import { type Viewer } from "./ontology.ts";

test("Ontology registry versioning", () => {
  const o = new Ontology();
  o.setSchemaVersion("2.0.0");
  assert.strictEqual(o.getSchemaVersion(), "2.0.0");
});

test("Ontology lineage and impact analysis", () => {
  const o = new Ontology();
  o.addLineage({
      upstream_id: "src1",
      upstream_field: "val",
      downstream_id: "dest1",
      downstream_field: "calc",
      timestamp: new Date().toISOString()
  });
  const impact = o.getImpact("src1", "val");
  assert.strictEqual(impact.length, 1);
});

test("Ontology action dry-run", () => {
    const o = new Ontology();
    const v: Viewer = { tenant_id: "t1", subject_id: "u1" };
    
    // Add dummy object
    o.upsert({
        type: "Dataset",
        id: "d1",
        tenant_id: "t1",
        readers: [],
        owner: "u1",
        classification: "public",
        properties: {},
        source_events: [],
        updated_at: new Date().toISOString()
    });

    o.registerAction({
        name: "testAction",
        description: "test",
        parameters: {},
        pre_conditions: () => true,
        policy_check: () => true
    });

    const result = o.dryRunAction(v, "testAction", "d1", {});
    assert.strictEqual(result.allowed, true);
});

test("legacy Ontology rejects bad versions, metrics, lineage and conflicting formulas", () => {
  const o = new Ontology();
  assert.throws(() => o.setSchemaVersion("v2"));
  o.setSchemaVersion("1.2.3-rc.1");
  o.registerMetric({ name: "rev", description: "d", formula: "sum(x)", governed: true });
  assert.throws(() => o.registerMetric({ name: "rev", description: "d", formula: "avg(x)", governed: true }));
  assert.throws(() => o.registerMetric({ name: "1bad", description: "d", formula: "f", governed: true }));
  assert.throws(() => o.addLineage({ upstream_id: "", upstream_field: "a", downstream_id: "b", downstream_field: "c", timestamp: new Date().toISOString() }));
  assert.throws(() => o.addLineage({ upstream_id: "a", upstream_field: "a", downstream_id: "b", downstream_field: "c", timestamp: "nope" }));
  assert.throws(() => o.registerAction({ name: "x", description: "", parameters: { p: "object" }, pre_conditions: () => true, policy_check: () => true }));
});

test("legacy Ontology transitive impact is cycle-safe", () => {
  const o = new Ontology();
  const ts = new Date().toISOString();
  const e = (a: string, b: string) => o.addLineage({ upstream_id: a, upstream_field: "f", downstream_id: b, downstream_field: "f", timestamp: ts });
  e("a", "b"); e("b", "c"); e("c", "a");
  assert.strictEqual(o.getImpact("a", "f").length, 1);
  assert.strictEqual(o.getTransitiveImpact("a", "f").length, 3);
});

test("legacy Ontology dry-run validates parameters", () => {
  const o = new Ontology();
  const v: Viewer = { tenant_id: "t1", subject_id: "u1" };
  o.upsert({ type: "Dataset", id: "d1", tenant_id: "t1", readers: [], owner: "u1", classification: "public", properties: {}, source_events: [], updated_at: new Date().toISOString() });
  o.registerAction({ name: "tag", description: "", parameters: { label: "string" }, pre_conditions: () => true, policy_check: () => true });
  assert.strictEqual(o.dryRunAction(v, "tag", "d1", {}).allowed, false);
  assert.strictEqual(o.dryRunAction(v, "tag", "d1", { label: 3 }).allowed, false);
  assert.strictEqual(o.dryRunAction(v, "tag", "d1", { label: "x", extra: 1 }).allowed, false);
  assert.strictEqual(o.dryRunAction(v, "tag", "d1", { label: "x" }).allowed, true);
});

test("legacy Ontology registerAction rejects malformed definitions", () => {
  const o = new Ontology();
  const ok = () => true;
  assert.throws(() => o.registerAction({ name: "do_it", description: "d", parameters: undefined as any, policy_check: ok, pre_conditions: ok }), /parameters object/);
  assert.throws(() => o.registerAction({ name: "do_it", description: "d", parameters: [] as any, policy_check: ok, pre_conditions: ok }), /parameters object/);
  assert.throws(() => o.registerAction({ name: "do_it", description: "d", parameters: {}, policy_check: undefined as any, pre_conditions: ok }), /policy_check/);
  assert.throws(() => o.registerAction({ name: "do_it", description: "d", parameters: {}, policy_check: ok, pre_conditions: "x" as any }), /pre_conditions/);
  o.registerAction({ name: "do_it", description: "d", parameters: {}, policy_check: ok, pre_conditions: ok });
});
