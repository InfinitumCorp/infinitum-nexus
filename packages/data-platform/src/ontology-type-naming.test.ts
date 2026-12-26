import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES } from "./ontology.ts";

test("object type names are PascalCase", () => {
  for (const n of OBJECT_TYPES) assert.match(n, /^[A-Z][a-zA-Z0-9]*$/, n);
});
