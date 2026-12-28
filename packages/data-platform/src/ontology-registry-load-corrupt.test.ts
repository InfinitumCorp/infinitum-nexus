import { test } from "node:test";
import assert from "node:assert/strict";
import { OntologyRegistry, OntologySchemaError, defaultRegistry } from "./ontology-registry.ts";

test("registry fromJSON rejects corrupted stored versions and unknown formats", () => {
  const snap = structuredClone(defaultRegistry().toJSON());
  assert.ok(OntologyRegistry.fromJSON(structuredClone(snap)));

  for (const bad of [0, -1, 1.5, "2" as unknown as number]) {
    const o = structuredClone(snap);
    o.object_types[0]!.version = bad;
    assert.throws(() => OntologyRegistry.fromJSON(o), OntologySchemaError);
    const l = structuredClone(snap);
    l.link_types[0]!.version = bad;
    assert.throws(() => OntologyRegistry.fromJSON(l), OntologySchemaError);
  }
  assert.throws(() => OntologyRegistry.fromJSON({ ...snap, format: "other" } as never), OntologySchemaError);
  assert.throws(() => OntologyRegistry.fromJSON(null as never), OntologySchemaError);
});
