import { test } from "node:test";
import assert from "node:assert/strict";
import { noteThread, noteCall, isMetadataOnly, threadKey, summarise } from "./hrvst.ts";
import { ConsentLedger, ledgerStore, SinkTransport } from "@infinitum/hrvst";

const T0 = new Date("2026-12-05T10:00:00Z");

function target() {
  const ledger = new ConsentLedger();
  ledger.grant({ owner: "cid:f", product: "fabric", now: T0, scopes: ["app_activity", "mail_metadata"] });
  const transport = new SinkTransport();
  return { owner: "cid:f", transport, consent: ledgerStore(ledger), now: () => T0 };
}

test("fabric: a thread count is recorded without the text", async () => {
  const t = target();
  const r = await noteThread(t, { threadId: "th_1", messages: 4 });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.packet.payload.threadId, "th_1");
  assert.equal(JSON.stringify(r.packet.payload).includes("hello"), false);
});

test("fabric: a call is its thread and its length", async () => {
  const t = target();
  const r = await noteCall(t, "th_2", 1_500);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.packet.payload.callSeconds, 1500);
});

test("fabric: threads are event-driven, so two inside one minute both land", async () => {
  const t = target();
  await noteThread(t, { threadId: "th_3", messages: 1 });
  const second = await noteThread(t, { threadId: "th_4", messages: 1 });
  assert.equal(second.ok, true);
  assert.equal(t.transport.count("app_activity"), 2);
});

test("fabric: the record carries no body and shortens long thread names", () => {
  assert.equal(isMetadataOnly("hello there"), true);
  assert.equal(isMetadataOnly('{"v":1}'), false);
  assert.equal(threadKey("abc"), "abc");
  assert.equal(threadKey("thread-abcdefghijkl"), "thread");
  assert.deepEqual(summarise([{ threadId: "a", messages: 2 }, { threadId: "b", messages: 3 }]), { threads: 2, messages: 5 });
});
