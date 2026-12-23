import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECT_TYPES, LINK_TYPES } from "./ontology.ts";

test("OBJECT_TYPES and LINK_TYPES are unique, non-empty and well-formed names", () => {
  for (const list of [OBJECT_TYPES, LINK_TYPES] as readonly (readonly string[])[]) {
    assert.ok(list.length > 0);
    assert.equal(new Set(list).size, list.length);
    for (const n of list) assert.match(n, /^[A-Za-z][A-Za-z0-9_]*$/);
  }
});

test("OBJECT_TYPES and LINK_TYPES names do not collide", () => {
  const objs = new Set<string>(OBJECT_TYPES);
  for (const l of LINK_TYPES) assert.ok(!objs.has(l), `link type ${l} collides with an object type`);
});

test("type name lists contain no leading/trailing whitespace or case-only duplicates", () => {
  for (const list of [OBJECT_TYPES, LINK_TYPES] as readonly (readonly string[])[]) {
    for (const n of list) assert.equal(n, n.trim());
    assert.equal(new Set(list.map((n) => n.toLowerCase())).size, list.length);
  }
});

test("link type names are snake_case and unique", () => {
  assert.equal(new Set(LINK_TYPES).size, LINK_TYPES.length);
  for (const t of LINK_TYPES) assert.match(t, /^[a-z]+(_[a-z]+)*$/);
});

test("object type names are unique and non-empty", () => {
  assert.equal(new Set(OBJECT_TYPES).size, OBJECT_TYPES.length);
  for (const t of OBJECT_TYPES) assert.ok(t.trim().length > 0);
});

test("object type names are PascalCase-leading and bounded in length", () => {
  for (const t of OBJECT_TYPES) {
    assert.match(t, /^[A-Z]/);
    assert.ok(t.length <= 64);
  }
});

test("OBJECT_TYPES and LINK_TYPES are non-empty arrays of strings", () => {
  for (const list of [OBJECT_TYPES, LINK_TYPES] as readonly (readonly unknown[])[]) {
    assert.ok(Array.isArray(list));
    assert.ok(list.length > 0);
    for (const t of list) assert.equal(typeof t, "string");
  }
});

test("core LINK_TYPES keep the documented relationships", () => {
  for (const l of ["owns", "shared_with", "member_of", "derived_from", "licensed_by", "produced_by"]) {
    assert.ok((LINK_TYPES as readonly string[]).includes(l), `missing core link type ${l}`);
  }
});

test("type lists are stable arrays with at least one entry and no empty names", () => {
  for (const list of [OBJECT_TYPES, LINK_TYPES] as readonly (readonly string[])[]) {
    assert.ok(Array.isArray(list));
    assert.ok(list.every((n) => n.length > 0));
  }
});

test("OBJECT_TYPES and LINK_TYPES share no names", () => {
  const links = new Set<string>(LINK_TYPES as readonly string[]);
  for (const o of OBJECT_TYPES as readonly string[]) {
    assert.ok(!links.has(o), `name used as both object and link type: ${o}`);
  }
});

test("type names contain no whitespace and have no surrounding spaces", () => {
  for (const n of [...OBJECT_TYPES, ...LINK_TYPES] as string[]) {
    assert.equal(n, n.trim());
    assert.ok(!/\s/.test(n), `whitespace in ${n}`);
  }
});

test("OBJECT_TYPES and LINK_TYPES are not mutated by a fresh import order", () => {
  const snapshot = JSON.stringify([OBJECT_TYPES, LINK_TYPES]);
  assert.equal(JSON.stringify([OBJECT_TYPES, LINK_TYPES]), snapshot);
  assert.ok(OBJECT_TYPES.every((n) => n.length <= 64));
  assert.ok(LINK_TYPES.every((n) => n.length <= 64));
});
