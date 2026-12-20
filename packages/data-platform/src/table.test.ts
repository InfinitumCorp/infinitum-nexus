// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryObjectStore } from "./storage.ts";
import { Table } from "./table.ts";

const part = (r: Record<string, unknown>) => String(r.p);

test("overwrite rejects unsafe partitions and leaves the table untouched", async () => {
  const store = new MemoryObjectStore();
  const t = new Table(store, "curated/things");
  await t.append([{ p: "k=a", v: 1 }], part);
  await assert.rejects(t.overwrite([{ p: "../../evil", v: 2 }], part, "rebuild"), /bad partition/);
  assert.deepEqual(await t.scan(), [{ p: "k=a", v: 1 }]);
});

test("append rejects unsafe partitions", async () => {
  const t = new Table(new MemoryObjectStore(), "curated/things");
  await assert.rejects(t.append([{ p: "a/../b" }], part), /bad partition/);
});

test("overwrite replaces rows and deleteWhere purges history", async () => {
  const t = new Table(new MemoryObjectStore(), "curated/things");
  await t.append([{ p: "k=a", v: 1 }, { p: "k=b", v: 2 }], part);
  await t.overwrite([{ p: "k=a", v: 3 }, { p: "k=b", v: 4 }], part, "rebuild");
  assert.equal((await t.scan()).length, 2);
  assert.equal(await t.deleteWhere((r) => r.v === 3, "gdpr"), 1);
  assert.deepEqual(await t.scan(), [{ p: "k=b", v: 4 }]);
  assert.equal((await t.metadata()).snapshots.length, 1);
});

test("failed commits do not leak data files", async () => {
  const store = new MemoryObjectStore();
  const t = new Table(store, "curated/things");
  await t.append([{ p: "k=a", v: 1 }, { p: "k=b", v: 2 }], part);
  const before = await store.list("");
  let fail = true;
  const realPutIf = store.putIf.bind(store);
  store.putIf = async (k, b, e) => {
    if (fail) throw new Error("commit boom");
    return realPutIf(k, b, e);
  };
  await assert.rejects(t.append([{ p: "k=c", v: 3 }], part), /commit boom/);
  await assert.rejects(t.overwrite([{ p: "k=d", v: 4 }], part, "rebuild"), /commit boom/);
  await assert.rejects(t.deleteWhere((r) => r.v === 1, "gdpr"), /commit boom/);
  assert.deepEqual(await store.list(""), before);
  fail = false;
  assert.equal((await t.scan()).length, 2);
});
