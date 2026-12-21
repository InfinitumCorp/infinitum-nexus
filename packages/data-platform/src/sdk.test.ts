// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Collector, type Transport } from "./sdk.ts";

/** A gateway that refuses any request body over `limit` characters. */
function limited(limit: number) {
  const stored: string[] = [];
  const transport: Transport = async (_url, init) => {
    if (init.body.length > limit) return { status: 413, json: async () => ({ error: "body too large" }) };
    const ids = (JSON.parse(init.body) as { events: { event_id: string }[] }).events.map((e) => e.event_id);
    stored.push(...ids);
    return { status: 200, json: async () => ({ accepted: ids }) };
  };
  return { stored, transport };
}

const collector = (transport: Transport) =>
  new Collector({ endpoint: "https://collect.example/v1/events", keyId: "k", secret: "test-only", product: "cumulus-cloud", transport, sleep: async () => {} });

const track = (c: Collector, id: string, note = "x") =>
  c.track({ event_id: id, event_type: "file.uploaded", tenant_id: "t", purpose: "service_operation", payload: { note } });

test("a batch that is too large is split until the gateway takes it", async () => {
  const g = limited(2_000);
  const c = collector(g.transport);
  const ids = Array.from({ length: 30 }, (_, i) => `e${i}`);
  for (const id of ids) track(c, id);
  const out = await c.flush();
  assert.deepEqual(out.rejected, []);
  assert.deepEqual(out.accepted, ids);
  assert.deepEqual(g.stored, ids);
  assert.equal(out.sent, 30);
  assert.equal(out.pending, 0);
});

test("only the event that is too large on its own is rejected", async () => {
  const g = limited(2_000);
  const c = collector(g.transport);
  track(c, "a");
  track(c, "huge", "y".repeat(5_000));
  track(c, "b");
  const out = await c.flush();
  assert.deepEqual(out.accepted, ["a", "b"]);
  assert.deepEqual(out.rejected, [{ event_id: "huge", status: 413, reason: "body too large" }]);
  assert.equal(out.pending, 0);
});

test("explicit undefined options keep their defaults", async () => {
  const g = limited(1_000_000);
  const c = new Collector({
    endpoint: "https://collect.example/v1/events", keyId: "k", secret: "test-only", product: "cumulus-cloud",
    transport: g.transport, batchSize: undefined, maxRetries: undefined, baseDelayMs: undefined, sleep: undefined,
  });
  track(c, "u1");
  const out = await c.flush();
  assert.deepEqual(out.accepted, ["u1"]);
});

test("invalid numeric options are rejected", () => {
  const base = { endpoint: "https://collect.example/v1/events", keyId: "k", secret: "test-only", product: "cumulus-cloud" };
  for (const bad of [{ batchSize: NaN }, { batchSize: 0 }, { maxRetries: NaN }, { maxRetries: -1 }, { baseDelayMs: Infinity }]) {
    assert.throws(() => new Collector({ ...base, ...bad }), /must be a finite number/);
  }
});
