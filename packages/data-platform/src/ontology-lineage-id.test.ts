import { test } from "node:test";
import assert from "node:assert/strict";
import { lineageId } from "./ontology-lineage.ts";

test("lineageId builds kind:name ids and scopes fields by parent", () => {
  assert.equal(lineageId("table" as never, "raw.events"), "table:raw.events");
  assert.equal(lineageId("column" as never, "subject_id", "table:raw.events"), "column:raw.events.subject_id");
});
