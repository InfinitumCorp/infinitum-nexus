// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES, LINK_TYPES } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";

test("defaultRegistry defines every OBJECT_TYPE and LINK_TYPE", () => {
  const reg = defaultRegistry();
  for (const t of OBJECT_TYPES) assert.ok(reg.objectType(t), `missing object type ${t}`);
  for (const l of LINK_TYPES) assert.ok(reg.linkType(l), `missing link type ${l}`);
  assert.equal(reg.objectTypes().length, OBJECT_TYPES.length);
  assert.equal(reg.linkTypes().length, LINK_TYPES.length);
});

test("defaultRegistry link endpoints reference registered object types", () => {
  const reg = defaultRegistry();
  const names = new Set<string>(OBJECT_TYPES);
  for (const l of reg.linkTypes()) {
    const ends = [...l.from, ...l.to];
    assert.ok(ends.length > 0, `link ${l.name} has no endpoint constraints`);
    for (const e of ends) assert.ok(names.has(e), `link ${l.name} references unknown type ${e}`);
  }
});
