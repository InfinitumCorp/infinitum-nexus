import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES } from "./ontology.ts";
import { parseRef, refOf } from "./ontology-query.ts";

test("parseRef inverts refOf for every object type, including ids containing colons", () => {
  for (const type of OBJECT_TYPES) {
    for (const id of ["x1", "a:b:c"]) {
      assert.deepEqual(parseRef(refOf({ type, id })), { type, id });
    }
  }
});

test("parseRef rejects empty id and leading colon", () => {
  const type = OBJECT_TYPES[0];
  assert.throws(() => parseRef(`${type}:`), /invalid object reference/);
  assert.throws(() => parseRef(`:abc`), /invalid object reference/);
});
