import test from "node:test";
import assert from "node:assert/strict";
import { LINK_TYPES } from "./ontology.ts";

test("link type names are unique", () => {
  assert.equal(new Set(LINK_TYPES).size, LINK_TYPES.length);
});
