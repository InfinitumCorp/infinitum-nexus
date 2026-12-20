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
        classification: "Public",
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
