import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES, LINK_TYPES } from "./ontology.ts";

test("object type names are unique and disjoint from link type names", () => {
  assert.equal(new Set(OBJECT_TYPES).size, OBJECT_TYPES.length);
  const links = new Set<string>(LINK_TYPES);
  for (const o of OBJECT_TYPES) assert.ok(!links.has(o) && !links.has(o.toLowerCase()));
});
