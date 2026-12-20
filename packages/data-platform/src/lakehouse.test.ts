// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Envelope } from "./envelope.ts";
import { dedupeKey, Lakehouse, partitionOf, STALE_CLAIM_MS } from "./lakehouse.ts";
import { MemoryObjectStore } from "./storage.ts";

const env = (id: string, over: Partial<Envelope> = {}): Envelope =>
  ({
    event_id: id,
    schema_version: "1",
    product: "drive",
    event_type: "file.created",
    occurred_at: "2026-03-04T10:00:00.000Z",
    received_at: "2026-03-04T10:00:01.000Z",
    tenant_id: "t1",
    subject_id: null,
    object_id: "o1",
    purpose: "product_operation",
    policy_ref: "p",
    classification: "metadata",
    payload: {},
    ...over,
  }) as Envelope;

test("dedupeKey separates tenants and is stable", () => {
  assert.equal(dedupeKey("a", "b"), dedupeKey("a", "b"));
  assert.notEqual(dedupeKey("a", "bc"), dedupeKey("ab", "c"));
  assert.match(dedupeKey("a", "b"), /^dedupe\/[0-9a-f]{2}\/[0-9a-f]{64}$/);
});

test("partitionOf uses row fields, then envelope, then defaults", () => {
  assert.equal(partitionOf({ product: "x", occurred_at: "2026-01-02T00:00:00Z" }), "product=x/date=2026-01-02");
  assert.equal(partitionOf({ envelope: env("e") }), "product=drive/date=2026-03-04");
  assert.equal(partitionOf({}), "product=unknown/date=1970-01-01");
});

test("appendRaw stores once and reports replays and in-batch duplicates", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  const r1 = await lh.appendRaw([{ envelope: env("e1"), retentionDays: 1 }, { envelope: env("e1"), retentionDays: 1 }]);
  assert.deepEqual(r1.added.map((e) => e.event_id), ["e1"]);
  assert.deepEqual(r1.duplicates, ["e1"]);
  const r2 = await lh.appendRaw([{ envelope: env("e1"), retentionDays: 1 }, { envelope: env("e2"), retentionDays: 1 }]);
  assert.deepEqual(r2.added.map((e) => e.event_id), ["e2"]);
  assert.deepEqual(r2.duplicates, ["e1"]);
  assert.equal((await lh.rawEvents()).length, 2);
  assert.equal((await lh.rawEvents((e) => e.event_id === "e2")).length, 1);
});

test("same event id in different tenants is not a duplicate", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  const r = await lh.appendRaw([{ envelope: env("e1"), retentionDays: 1 }, { envelope: env("e1", { tenant_id: "t2" }), retentionDays: 1 }]);
  assert.equal(r.added.length, 2);
});

test("purgeObject keeps only the deletion event for that object", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  await lh.appendRaw([
    { envelope: env("e1"), retentionDays: 30 },
    { envelope: env("e2", { event_type: "file.deleted" }), retentionDays: 30 },
    { envelope: env("e3", { object_id: "o2" }), retentionDays: 30 },
    { envelope: env("e4", { tenant_id: "t2" }), retentionDays: 30 },
  ]);
  const res = await lh.purgeObject("t1", "o1", "e2");
  assert.equal(res.raw, 1);
  const left = (await lh.rawEvents()).map((e) => e.event_id).sort();
  assert.deepEqual(left, ["e2", "e3", "e4"]);
});

test("purgeExpired drops expired rows and frees their dedupe markers", async () => {
  const store = new MemoryObjectStore();
  const lh = new Lakehouse(store);
  await lh.appendRaw([{ envelope: env("old"), retentionDays: 1 }, { envelope: env("new"), retentionDays: 365 }]);
  const res = await lh.purgeExpired(new Date("2026-03-10T00:00:00Z"));
  assert.equal(res.raw, 1);
  assert.deepEqual((await lh.rawEvents()).map((e) => e.event_id), ["new"]);
  // the expired id may be reused; the live one stays deduplicated
  const again = await lh.appendRaw([{ envelope: env("old"), retentionDays: 1 }, { envelope: env("new"), retentionDays: 1 }]);
  assert.deepEqual(again.added.map((e) => e.event_id), ["old"]);
  assert.deepEqual(again.duplicates, ["new"]);
});

test("a failed raw write releases claims so a retry succeeds", async () => {
  const lh = new Lakehouse(new MemoryObjectStore());
  const orig = lh.raw.append.bind(lh.raw);
  lh.raw.append = async () => {
    throw new Error("boom");
  };
  await assert.rejects(lh.appendRaw([{ envelope: env("e1"), retentionDays: 1 }]), /boom/);
  lh.raw.append = orig;
  const r = await lh.appendRaw([{ envelope: env("e1"), retentionDays: 1 }]);
  assert.equal(r.added.length, 1);
});

test("a stale pending claim with no stored event is taken over; a fresh one is not", async () => {
  const store = new MemoryObjectStore();
  const lh = new Lakehouse(store);
  const key = dedupeKey("t1", "e1");
  const enc = new TextEncoder();
  await store.put(key, enc.encode(`pending:${new Date().toISOString()}`));
  assert.equal((await lh.appendRaw([{ envelope: env("e1"), retentionDays: 1 }])).duplicates.length, 1);
  await store.put(key, enc.encode(`pending:${new Date(Date.now() - STALE_CLAIM_MS - 1000).toISOString()}`));
  assert.equal((await lh.appendRaw([{ envelope: env("e1"), retentionDays: 1 }])).added.length, 1);
});

test("appendRaw rejects an invalid retention before claiming any event", async () => {
  const store = new MemoryObjectStore();
  const lh = new Lakehouse(store);
  await assert.rejects(lh.appendRaw([{ envelope: env("g1"), retentionDays: 1 }, { envelope: env("b1"), retentionDays: Number.NaN }]), /invalid retention/);
  const r = await lh.appendRaw([{ envelope: env("g1"), retentionDays: 1 }]);
  assert.deepEqual(r.duplicates, []);
  assert.equal(r.added.length, 1);
});

test("a store error while claiming a later event releases earlier claims", async () => {
  const store = new MemoryObjectStore();
  const lh = new Lakehouse(store);
  const bad = dedupeKey("t1", "b1");
  const putIf = store.putIf.bind(store);
  store.putIf = async (k: string, v: Uint8Array, etag: string | null) => {
    if (k === bad) throw new Error("store down");
    return putIf(k, v, etag);
  };
  await assert.rejects(lh.appendRaw([{ envelope: env("g1"), retentionDays: 1 }, { envelope: env("b1"), retentionDays: 1 }]), /store down/);
  store.putIf = putIf;
  const r = await lh.appendRaw([{ envelope: env("g1"), retentionDays: 1 }]);
  assert.deepEqual(r.duplicates, []);
  assert.equal(r.added.length, 1);
});
