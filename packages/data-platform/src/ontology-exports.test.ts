// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as dp from "./index.ts";

test("package barrel exposes the ontology surface", () => {
  for (const name of ["Ontology", "OBJECT_TYPES", "LINK_TYPES", "createOntologyApi", "createPlatform"]) {
    assert.ok(name in dp, `missing export ${name}`);
  }
});
