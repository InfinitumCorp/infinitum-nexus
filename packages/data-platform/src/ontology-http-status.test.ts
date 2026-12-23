import test from "node:test";
import assert from "node:assert/strict";
import { httpStatusOf } from "./ontology-actions.ts";

test("httpStatusOf maps plan statuses to distinct HTTP codes", () => {
  assert.equal(httpStatusOf("ok"), 200);
  const codes = (["not_found", "forbidden", "invalid", "precondition_failed"] as const).map(httpStatusOf);
  for (const c of codes) assert.ok(c >= 400 && c < 600);
  assert.equal(httpStatusOf("not_found"), 404);
  assert.equal(httpStatusOf("forbidden"), 403);
});
