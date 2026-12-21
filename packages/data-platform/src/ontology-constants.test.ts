import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES, LINK_TYPES } from "./ontology.ts";

test("OBJECT_TYPES and LINK_TYPES are unique, non-empty and well-formed names", () => {
  for (const list of [OBJECT_TYPES, LINK_TYPES] as readonly (readonly string[])[]) {
    assert.ok(list.length > 0);
    assert.equal(new Set(list).size, list.length);
    for (const n of list) assert.match(n, /^[A-Za-z][A-Za-z0-9_]*$/);
  }
});
