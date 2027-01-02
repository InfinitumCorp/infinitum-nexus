// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryTenancy, PolicyService, type PolicyRecord } from "./policy.ts";

const rec = (o: Partial<PolicyRecord> = {}): PolicyRecord => ({
  id: "p1", tenant_id: "t1", product: "veil", purposes: ["service_operation"], exportAllowed: false, sourceRights: "first_party", ...o,
});

test("put rejects non-positive or fractional retentionDays", () => {
  const s = new PolicyService(new MemoryTenancy());
  for (const d of [0, -5, 1.5, Number.NaN, Infinity]) {
    assert.throws(() => s.put(rec({ retentionDays: d })), /positive integer/);
  }
  assert.equal(s.get("t1", "veil"), undefined);
  s.put(rec({ retentionDays: 7 }));
  assert.equal(s.get("t1", "veil")?.retentionDays, 7);
});

test("put rejects excluded and unknown products", () => {
  const s = new PolicyService(new MemoryTenancy());
  assert.throws(() => s.put(rec({ product: "aether" })), /excluded/);
  assert.throws(() => s.put(rec({ product: "nope" })), /no collection contract/);
});

test("put copies purposes and optIn/optOut round-trip", () => {
  const s = new PolicyService(new MemoryTenancy());
  const r = rec();
  s.put(r);
  r.purposes.push("security");
  assert.deepEqual(s.get("t1", "veil")?.purposes, ["service_operation"]);
  assert.equal(s.byId("p1")?.tenant_id, "t1");
  s.optIn("veil", "c1");
  assert.equal(s.hasOptIn("veil", "c1"), true);
  s.optOut("veil", "c1");
  assert.equal(s.hasOptIn("veil", "c1"), false);
});
