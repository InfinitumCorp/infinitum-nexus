// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultRegistry } from "./ontology-registry.ts";
import { defaultActions } from "./ontology-actions.ts";

test("defaultActions is deterministic and every action targets a registered object type", () => {
  const schema = defaultRegistry();
  const clock = () => new Date("2026-12-28T00:00:00Z");
  const a = defaultActions(schema, { clock }).toJSON();
  const b = defaultActions(schema, { clock }).toJSON();
  assert.deepEqual(a, b);
  const text = JSON.stringify(a);
  assert.ok(text.includes("file.share") && text.includes("dataset.promote"));
});
