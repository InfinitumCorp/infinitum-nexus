// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { CidTenancy } from "./tenancy.ts";

function setup(over: Partial<ConstructorParameters<typeof CidTenancy>[0]> = {}) {
  let t = 0;
  const calls: string[] = [];
  const orgs: Record<string, string | null> = { alice: "org-1", bob: null };
  const dir = new CidTenancy({
    membership: async (cid) => {
      calls.push(cid);
      const id = orgs[cid];
      return id ? { id } : null;
    },
    now: () => t,
    ttlMs: 1000,
    ...over,
  });
  return { dir, calls, orgs, advance: (ms: number) => (t += ms) };
}

test("organization member matches only their own org", async () => {
  const { dir } = setup();
  assert.equal(await dir.isMember("org-1", "alice"), true);
  assert.equal(await dir.isMember("org-2", "alice"), false);
  assert.equal(await dir.isMember("org-1", "bob"), false);
});

test("personal tenant is allowed without a membership lookup", async () => {
  const { dir, calls } = setup({ personalTenantOf: (cid) => `p-${cid}` });
  assert.equal(await dir.isMember("p-bob", "bob"), true);
  assert.equal(await dir.isMember("p-alice", "bob"), false);
  assert.equal(calls.filter((c) => c === "bob").length, 1);
});

test("answers are cached within ttl and refreshed after it", async () => {
  const { dir, calls, orgs, advance } = setup();
  assert.equal(await dir.isMember("org-1", "alice"), true);
  orgs.alice = null; // revoked
  advance(500);
  assert.equal(await dir.isMember("org-1", "alice"), true);
  assert.equal(calls.length, 1);
  advance(600);
  assert.equal(await dir.isMember("org-1", "alice"), false);
  assert.equal(calls.length, 2);
});

test("explicitly undefined ttlMs/now fall back to defaults so the cache still expires", async () => {
  let calls = 0;
  const dir = new CidTenancy({
    membership: async () => (calls++, { id: "org-1" }),
    ttlMs: undefined,
    now: undefined,
  });
  assert.equal(await dir.isMember("org-1", "alice"), true);
  assert.equal(await dir.isMember("org-1", "alice"), true);
  assert.equal(calls, 1);
});

test("rejects NaN/negative/infinite ttlMs so membership cannot be cached forever", () => {
  for (const ttlMs of [NaN, -1, Infinity]) {
    assert.throws(() => new CidTenancy({ membership: async () => null, ttlMs }), /ttlMs/);
  }
});
