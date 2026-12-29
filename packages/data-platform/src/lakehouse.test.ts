// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { Lakehouse, dedupeKey, partitionOf, STALE_CLAIM_MS } from "./lakehouse.ts";
import { MemoryObjectStore } from "./storage.ts";
import type { Envelope } from "./envelope.ts";

const env = (id: string, over: Partial<Envelope> = {}): Envelope =>
  ({
    event_id: id,
    schema_version: "1",
    product: "nexus",
    event_type: "file.created",
    occurred_at: "2026-12-01T10:00:00.000Z",
    received_at: "2026-12-01T10:00:01.000Z",
    tenant_id: "t1",
    subject_id: null,
    object_id: "o1",
    purpose: "operations",
    policy_ref: "p1",
    classification: "internal",
    payload: {},
    ...over,
  }) as unknown as Envelope;

test("dedupeKey is stable, tenant-scoped and sharded", () => {
  assert.equal(dedupeKey("t1", "e1"), dedupeKey("t1", "e1"));
  assert.notEqual(dedupeKey("t1", "e1"), dedupeKey("t2", "e1"));
  assert.match(dedupeKey("t1", "e1"), /^dedupe\/[0-9a-f]{2}\/[0-9a-f]{64}$/);
  // NUL separator prevents ("a","bc") colliding with ("ab","c")
  assert.notEqual(dedupeKey("a", "bc"), dedupeKey("ab", "c"));
});

test("partitionOf uses row fields, envelope fallback, then defaults", () => {
  assert.equal(partitionOf({ product: "x", occurred_at: "2026-01-02T00:00:00Z" }), "product=x/date=2026-01-02");
  assert.equal(partitionOf({ envelope: env("e") }), "product=nexus/date=2026-12-01");
  assert.equal(partitionOf({}), "product=unknown/date=1970-01-01");
});

test("appendRaw stores once and drops replays, within and across calls", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  const r1 = await lh.appendRaw([
    { envelope: env("a"), retentionDays: 30 },
    { envelope: env("a"), retentionDays: 30 },
    { envelope: env("b"), retentionDays: 30 },
  ]);
  assert.deepEqual(r1.added.map((e) => e.event_id), ["a", "b"]);
  assert.deepEqual(r1.duplicates, ["a"]);
  const r2 = await lh.appendRaw([{ envelope: env("a"), retentionDays: 30 }, { envelope: env("c"), retentionDays: 30 }]);
  assert.deepEqual(r2.added.map((e) => e.event_id), ["c"]);
  assert.deepEqual(r2.duplicates, ["a"]);
  assert.equal((await lh.rawEvents()).length, 3);
  assert.deepEqual((await lh.rawEvents((e) => e.event_id === "b")).map((e) => e.event_id), ["b"]);
});

test("same event_id in different tenants is not a duplicate", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  const r = await lh.appendRaw([
    { envelope: env("a", { tenant_id: "t1" }), retentionDays: 1 },
    { envelope: env("a", { tenant_id: "t2" }), retentionDays: 1 },
  ]);
  assert.equal(r.added.length, 2);
});

test("a stale pending claim with no raw row is taken over; a fresh one is not", async () => {
  const store = new MemoryObjectStore();
  const lh = new Lakehouse(store);
  const e = env("x");
  const key = dedupeKey(e.tenant_id, e.event_id);
  await store.put(key, new TextEncoder().encode(`pending:${new Date().toISOString()}`));
  assert.deepEqual((await lh.appendRaw([{ envelope: e, retentionDays: 1 }])).duplicates, ["x"]);
  const old = new Date(Date.now() - STALE_CLAIM_MS - 60_000).toISOString();
  await store.put(key, new TextEncoder().encode(`pending:${old}`));
  assert.deepEqual((await lh.appendRaw([{ envelope: e, retentionDays: 1 }])).added.map((v) => v.event_id), ["x"]);
});

test("purgeObject removes earlier events but keeps the tombstone and other objects", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  await lh.appendRaw([
    { envelope: env("e1", { object_id: "o1" }), retentionDays: 30 },
    { envelope: env("e2", { object_id: "o1" }), retentionDays: 30 },
    { envelope: env("e3", { object_id: "o2" }), retentionDays: 30 },
    { envelope: env("e4", { object_id: "o1", tenant_id: "t2" }), retentionDays: 30 },
  ]);
  const res = await lh.purgeObject("t1", "o1", "e2");
  assert.equal(res.raw, 1);
  const left = (await lh.rawEvents()).map((e) => e.event_id).sort();
  assert.deepEqual(left, ["e2", "e3", "e4"]);
});

test("purgeExpired drops past-retention rows and frees their dedupe markers", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  await lh.appendRaw([
    { envelope: env("short"), retentionDays: 1 },
    { envelope: env("long"), retentionDays: 365 },
  ]);
  const res = await lh.purgeExpired(new Date("2026-12-10T00:00:00Z"));
  assert.equal(res.raw, 1);
  assert.deepEqual((await lh.rawEvents()).map((e) => e.event_id), ["long"]);
  // the expired id may now be reused, the live one may not
  const again = await lh.appendRaw([{ envelope: env("short"), retentionDays: 1 }, { envelope: env("long"), retentionDays: 1 }]);
  assert.deepEqual(again.added.map((e) => e.event_id), ["short"]);
  assert.deepEqual(again.duplicates, ["long"]);
});
