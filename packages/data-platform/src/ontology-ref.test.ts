import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRef, refOf, OntologyQueryError } from "./ontology-query.ts";

test("refOf and parseRef round-trip, keeping colons inside ids", () => {
  const ref = refOf({ type: "Workflow", id: "a:b:c" } as never);
  assert.equal(ref, "Workflow:a:b:c");
  assert.deepEqual(parseRef(ref), { type: "Workflow", id: "a:b:c" });
});

test("parseRef rejects malformed references", () => {
  for (const bad of ["", "Workflow", "Workflow:", ":x", "Nope:1"]) {
    assert.throws(() => parseRef(bad), (e: unknown) => e instanceof OntologyQueryError && /invalid object reference/.test(e.message));
  }
});
