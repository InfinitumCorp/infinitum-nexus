import { test } from "node:test";
import assert from "node:assert/strict";
import { OntologyRegistry, OntologySchemaError, defaultRegistry } from "./ontology-registry.ts";

test("deprecation rejects unregistered types and unregistered replacements without changing state", () => {
  const empty = new OntologyRegistry();
  assert.throws(() => empty.deprecateObjectType("Workflow", "gone"), (e: unknown) => e instanceof OntologySchemaError && /not registered/.test(e.problems.join()));

  const r = defaultRegistry();
  const before = r.history().length;
  assert.throws(() => r.deprecateObjectType("Workflow", "gone", "Nope" as never), /replacement Nope is not registered/);
  assert.equal(r.history().length, before);
  assert.equal(r.objectType("Workflow")!.deprecated, undefined);
});
