// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { Table, type Row } from "./table.ts";
import { MemoryObjectStore } from "./storage.ts";

const part = (r: Row) => `product=${String(r.product)}`;

test("table name must be zone/name", () => {
  const s = new MemoryObjectStore();
  assert.throws(() => new Table(s, "bad"), /zone\/name/);
  assert.throws(() => new Table(s, "Raw/x"), /zone\/name/);
  assert.doesNotThrow(() => new Table(s, "raw/events"));
});

test("empty table scans empty and has no snapshot", async () => {
  const t = new Table(new MemoryObjectStore(), "raw/events");
  assert.deepEqual(await t.scan(), []);
  const m = await t.metadata();
  assert.equal(m.current_snapshot_id, null);
  assert.equal(await t.append([], part), null);
  assert.equal(await t.deleteWhere(() => true, "x"), 0);
});

test("append groups by partition, chains snapshots and scans with filter", async () => {
  const t = new Table(new MemoryObjectStore(), "raw/events");
  const s1 = await t.append([{ id: 1, product: "a" }, { id: 2, product: "b" }, { id: 3, product: "a" }], part);
  assert.equal(s1?.data_files.length, 2);
  assert.equal(s1?.summary.added_rows, 3);
  const s2 = await t.append([{ id: 4, product: "a" }], part);
  assert.equal(s2?.parent_id, s1?.snapshot_id);
  assert.equal(s2?.data_files.length, 3);
  assert.equal((await t.scan()).length, 4);
  assert.deepEqual((await t.scan((r) => r.product === "b")).map((r) => r.id), [2]);
  assert.equal((await t.metadata()).last_sequence, 2);
});

test("append and overwrite reject bad partitions without writing", async () => {
  const store = new MemoryObjectStore();
  const t = new Table(store, "raw/events");
  await assert.rejects(t.append([{ product: "a/../b" }], () => "../x"), /bad partition/);
  await assert.rejects(t.overwrite([{ product: "a" }], () => "Bad Part", "r"), /bad partition/);
  assert.equal((await t.metadata()).snapshots.length, 0);
  assert.deepEqual(await t.scan(), []);
});

test("deleteWhere purges rows, expires history and removes orphan files", async () => {
  const store = new MemoryObjectStore();
  const t = new Table(store, "raw/events");
  const s1 = await t.append([{ id: 1, product: "a" }, { id: 2, product: "a" }], part);
  await t.append([{ id: 3, product: "b" }], part);
  const oldPath = s1!.data_files[0]!.path;
  assert.equal(await t.deleteWhere((r) => r.id === 1, "gdpr"), 1);
  assert.deepEqual((await t.scan()).map((r) => r.id).sort(), [2, 3]);
  const m = await t.metadata();
  assert.equal(m.snapshots.length, 1);
  assert.equal(m.snapshots[0]!.operation, "delete");
  assert.equal(m.snapshots[0]!.summary.reason, "gdpr");
  assert.equal(await store.get(oldPath), undefined);
  assert.equal(await t.deleteWhere((r) => r.id === 99, "none"), 0);
  assert.equal((await t.metadata()).last_sequence, 3);
});

test("deleteWhere of every row in a file drops the file", async () => {
  const t = new Table(new MemoryObjectStore(), "raw/events");
  await t.append([{ id: 1, product: "a" }, { id: 2, product: "b" }], part);
  assert.equal(await t.deleteWhere((r) => r.product === "a", "r"), 1);
  const snap = (await t.metadata()).snapshots[0]!;
  assert.equal(snap.data_files.length, 1);
  assert.equal(snap.data_files[0]!.partition, "product=b");
});

test("overwrite replaces contents and deletes old files", async () => {
  const store = new MemoryObjectStore();
  const t = new Table(store, "curated/x");
  const s1 = await t.append([{ id: 1, product: "a" }], part);
  const oldPath = s1!.data_files[0]!.path;
  await t.overwrite([{ id: 9, product: "z" }], part, "rebuild");
  assert.deepEqual(await t.scan(), [{ id: 9, product: "z" }]);
  assert.equal(await store.get(oldPath), undefined);
  const m = await t.metadata();
  assert.equal(m.snapshots.length, 1);
  assert.equal(m.snapshots[0]!.operation, "overwrite");
  await t.overwrite([], part, "empty");
  assert.deepEqual(await t.scan(), []);
});

test("concurrent appends in one process are serialized without losing rows", async () => {
  const t = new Table(new MemoryObjectStore(), "raw/events");
  await Promise.all(Array.from({ length: 12 }, (_, i) => t.append([{ id: i, product: "a" }], part)));
  assert.equal((await t.scan()).length, 12);
  assert.equal((await t.metadata()).last_sequence, 12);
});

test("two Table handles on one store do not lose commits (CAS retry)", async () => {
  const store = new MemoryObjectStore();
  const a = new Table(store, "raw/events");
  const b = new Table(store, "raw/events");
  await Promise.all([a.append([{ id: 1, product: "a" }], part), b.append([{ id: 2, product: "a" }], part)]);
  assert.deepEqual((await a.scan()).map((r) => r.id).sort(), [1, 2]);
});

test("scan fails loudly when a data file is missing", async () => {
  const store = new MemoryObjectStore();
  const t = new Table(store, "raw/events");
  const s = await t.append([{ id: 1, product: "a" }], part);
  await store.delete(s!.data_files[0]!.path);
  await assert.rejects(t.scan(), /missing data file/);
});
