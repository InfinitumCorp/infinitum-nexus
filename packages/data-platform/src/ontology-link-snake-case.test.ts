import { test } from "node:test";
import assert from "node:assert/strict";
import { LINK_TYPES } from "./ontology.ts";

test("link type names are lower snake_case", () => {
  for (const l of LINK_TYPES) assert.match(l, /^[a-z]+(_[a-z]+)*$/);
});
