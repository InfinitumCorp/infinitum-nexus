// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CidTenancy } from "./tenancy.ts";

test("organization member matches only its own tenant", async () => {
  const t = new CidTenancy({ membership: async (cid) => (cid === "c1" ? { id: "org1" } : null) });
  assert.equal(await t.isMember("org1", "c1"), true);
  assert.equal(await t.isMember("org2", "c1"), false);
  assert.equal(await t.isMember("org1", "c2"), false);
});

test("personal tenant matches without a membership lookup", async () => {
  let calls = 0;
  const t = new CidTenancy({
    membership: async () => { calls++; return null; },
    personalTenantOf: (cid) => `p_${cid}`,
  });
  assert.equal(await t.isMember("p_c1", "c1"), true);
  assert.equal(await t.isMember("p_c2", "c1"), false);
  assert.equal(calls, 1);
});

test("raw cid is not a tenant unless derived", async () => {
  const t = new CidTenancy({ membership: async () => null });
  assert.equal(await t.isMember("c1", "c1"), false);
});

test("membership answers are cached until ttl then revoked", async () => {
  let now = 1000;
  let org: { id: string } | null = { id: "org1" };
  let calls = 0;
  const t = new CidTenancy({ membership: async () => { calls++; return org; }, ttlMs: 100, now: () => now });
  assert.equal(await t.isMember("org1", "c1"), true);
  org = null;
  now += 100;
  assert.equal(await t.isMember("org1", "c1"), true);
  assert.equal(calls, 1);
  now += 1;
  assert.equal(await t.isMember("org1", "c1"), false);
  assert.equal(calls, 2);
});
