// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryTenancy, Pseudonymizer } from "./policy.ts";

test("Pseudonymizer is stable per tenant and unlinkable across tenants", () => {
  const p = new Pseudonymizer("x".repeat(32));
  const a = p.subject("t1", "cid1");
  assert.equal(a, p.subject("t1", "cid1"));
  assert.notEqual(a, p.subject("t2", "cid1"));
  assert.notEqual(a, p.subject("t1", "cid2"));
  assert.match(a, /^sub_[0-9a-f]{32}$/);
});

test("Pseudonymizer rejects short secrets", () => {
  assert.throws(() => new Pseudonymizer("short"), /32 bytes/);
});

test("MemoryTenancy add/remove membership", () => {
  const t = new MemoryTenancy().add("t1", "c1");
  assert.equal(t.isMember("t1", "c1"), true);
  assert.equal(t.isMember("t2", "c1"), false);
  t.remove("t1", "c1");
  assert.equal(t.isMember("t1", "c1"), false);
});
