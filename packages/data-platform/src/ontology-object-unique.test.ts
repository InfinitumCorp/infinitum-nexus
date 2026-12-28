import test from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES } from "./ontology.ts";

test("object type names are unique and non-empty", () => {
  assert.equal(new Set(OBJECT_TYPES).size, OBJECT_TYPES.length);
  for (const t of OBJECT_TYPES) assert.ok(String(t).length > 0);
});
