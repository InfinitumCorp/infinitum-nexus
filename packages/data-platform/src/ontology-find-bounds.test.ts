import { test } from "node:test";
import assert from "node:assert/strict";
import { findObjects, MAX_LIMIT, OntologyQueryError } from "./ontology-query.ts";

const ont = { all: () => [], canRead: () => true } as never;
const viewer = { tenant_id: "t1" } as never;

test("findObjects: unknown type throws OntologyQueryError", () => {
  assert.throws(() => findObjects(ont, viewer, { type: "Nope" } as never), OntologyQueryError);
});

test("findObjects: negative limit/offset clamp and empty result", () => {
  const r = findObjects(ont, viewer, { limit: -5, offset: -2 });
  assert.deepEqual(r, { objects: [], total: 0 });
  assert.equal(MAX_LIMIT, 500);
});
