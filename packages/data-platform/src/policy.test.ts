// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryTenancy, PolicyService, Pseudonymizer, type PolicyRecord } from "./policy.ts";

const rec = (over: Partial<PolicyRecord> = {}): PolicyRecord => ({
  id: "pol_1",
  tenant_id: "org_a",
  product: "cumulus-id",
  purposes: ["security", "service_operation"],
  exportAllowed: false,
  sourceRights: "first_party",
  ...over,
});
const check = { product: "cumulus-id", eventType: "account.created", tenantId: "org_a", purpose: "security" as const, subjectCid: "cid_1" };

function svc() {
  return new PolicyService(new MemoryTenancy().add("org_a", "cid_1"));
}

test("put rejects NaN, negative and infinite retentionDays", () => {
  const s = svc();
  for (const retentionDays of [Number.NaN, -1, Infinity, -Infinity]) {
    assert.throws(() => s.put(rec({ retentionDays })), /retentionDays/);
  }
  s.put(rec({ retentionDays: 0 }));
});

test("put rejects excluded products and products without a contract", () => {
  const s = svc();
  assert.throws(() => s.put(rec({ product: "odin" })), /excluded/);
  assert.throws(() => s.put(rec({ product: "nope" })), /no collection contract/);
});

test("put copies the record so later mutation does not change policy", () => {
  const s = svc();
  const r = rec();
  s.put(r);
  r.purposes.push("billing");
  assert.deepEqual(s.get("org_a", "cumulus-id")?.purposes, ["security", "service_operation"]);
  assert.equal(s.byId("pol_1")?.tenant_id, "org_a");
  assert.equal(s.byId("missing"), undefined);
});

test("decide allows and caps retention at the contract maximum", async () => {
  const s = svc();
  s.put(rec({ retentionDays: 9999 }));
  const d = await s.decide(check);
  assert.ok(d.ok);
  assert.equal(d.retentionDays, 400);
  s.put(rec({ retentionDays: 30 }));
  const d2 = await s.decide(check);
  assert.ok(d2.ok);
  assert.equal(d2.retentionDays, 30);
});

test("decide denies with the right status and reason", async () => {
  const s = svc();
  const denied = async (c: Partial<typeof check>) => {
    const d = await s.decide({ ...check, ...c });
    assert.ok(!d.ok);
    return d;
  };
  assert.equal((await denied({ product: "odin" })).status, 403);
  assert.equal((await denied({ eventType: "bogus" })).status, 422);
  assert.match((await denied({})).reason, /no policy record/);
  s.put(rec({ purposes: ["service_operation"] }));
  assert.match((await denied({})).reason, /tenant does not allow security/);
  s.put(rec());
  const noSubject = await denied({ subjectCid: undefined });
  assert.equal(noSubject.status, 422);
  assert.match((await denied({ subjectCid: "cid_other" })).reason, /not a member/);
  assert.ok((await s.decide(check)).ok);
});

test("tenancy removal revokes access; opt-ins use the injected key", async () => {
  const t = new MemoryTenancy().add("org_a", "cid_1");
  const s = new PolicyService(t, { optInKey: (p, c) => `k:${p}:${c.length}` });
  s.put(rec());
  t.remove("org_a", "cid_1");
  assert.ok(!(await s.decide(check)).ok);
  s.optIn("hrvst", "cid_1");
  assert.ok(s.hasOptIn("hrvst", "cid_1"));
  s.optOut("hrvst", "cid_1");
  assert.ok(!s.hasOptIn("hrvst", "cid_1"));
  s.loadOptInKeys(["k:hrvst:5"]);
  assert.ok(s.hasOptIn("hrvst", "cid_1"));
});

test("Pseudonymizer is stable per tenant, distinct across tenants, and needs a long secret", () => {
  assert.throws(() => new Pseudonymizer("short"), /32 bytes/);
  const p = new Pseudonymizer("x".repeat(32));
  assert.equal(p.subject("org_a", "cid_1"), p.subject("org_a", "cid_1"));
  assert.notEqual(p.subject("org_a", "cid_1"), p.subject("org_b", "cid_1"));
  assert.notEqual(p.subject("org_a", "cid_1"), p.subject("org_a", "cid_2"));
  assert.match(p.subject("org_a", "cid_1"), /^sub_[0-9a-f]{32}$/);
});
