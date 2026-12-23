import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES, LINK_TYPES } from "./ontology.ts";

test("type names are unique case-insensitively", () => {
  for (const list of [OBJECT_TYPES, LINK_TYPES] as readonly (readonly string[])[]) {
    assert.equal(new Set(list.map((n) => n.toLowerCase())).size, list.length);
  }
});
