import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { deliverDueWebhooks } from "./webhook-runner.ts";
import { verifyWebhook, WEBHOOK_SIGNATURE_HEADER } from "./webhooks.ts";
import { WEBHOOK_QUEUE_MAX, appendPendingDeliveries } from "./webhook-admin.ts";

const T0 = Date.parse("2026-12-03T06:00:00Z");

function setup(now: { value: number }) {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    limits: {},
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date(now.value),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  return lab;
}

const okFetch = (status: number, seen: Array<{ url: string; headers: Record<string, string>; body: string }> = []) =>
  (async (input: unknown, init?: RequestInit) => {
    seen.push({ url: String(input), headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(null, { status });
  }) as typeof fetch;

test("a push queues one signed delivery for each subscribed endpoint, with metadata only", async () => {
  const now = { value: T0 };
  const lab = setup(now);
  const repo = lab.createRepository("alice", "client-a", "core");
  const hook = lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/push", events: ["push"] });
  lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/status", events: ["commit_status"] });
  lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "Init", changes: { "secret.txt": "TOP-SECRET-CONTENT" } });
  const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const summary = await deliverDueWebhooks(lab, { nowMs: () => now.value, fetchImpl: okFetch(200, seen) });
  assert.deepEqual(summary, { attempted: 1, delivered: 1, rescheduled: 0, dropped: 0 });
  assert.equal(seen[0]!.url, "https://hooks.example.com/push");
  assert.equal(seen[0]!.body.includes("TOP-SECRET-CONTENT"), false, "file content is never sent");
  const body = JSON.parse(seen[0]!.body);
  assert.equal(body.event, "push");
  assert.equal(body.data.branch, "main");
  assert.ok(body.data.commit);
  assert.equal(lab.webhooks("alice", "client-a").find(h => h.id === hook.hook.id)?.id, hook.hook.id);
});

test("each attempt is signed with the endpoint's own secret and verifies", async () => {
  const now = { value: T0 };
  const lab = setup(now);
  const created = lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/repo", events: ["repository.create"] });
  lab.createRepository("alice", "client-a", "docs");
  const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  await deliverDueWebhooks(lab, { nowMs: () => now.value, fetchImpl: okFetch(204, seen) });
  const headers = seen[0]!.headers;
  assert.equal(verifyWebhook(created.secret, seen[0]!.body, headers[WEBHOOK_SIGNATURE_HEADER]!, now.value).ok, true);
  assert.equal(verifyWebhook("x".repeat(32), seen[0]!.body, headers[WEBHOOK_SIGNATURE_HEADER]!, now.value).ok, false, "another secret must not verify");
});

test("tenant isolation: another organization's endpoints never receive the event", async () => {
  const now = { value: T0 };
  const lab = setup(now);
  lab.createWebhook("bob", "client-b", { url: "https://hooks.example.com/bob", events: ["repository.create"] });
  lab.createRepository("alice", "client-a", "private");
  const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const summary = await deliverDueWebhooks(lab, { nowMs: () => now.value, fetchImpl: okFetch(200, seen) });
  assert.equal(summary.attempted, 0);
  assert.equal(seen.length, 0);
});

test("a retryable failure is rescheduled with the policy delay, then delivered", async () => {
  const now = { value: T0 };
  const lab = setup(now);
  lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/r", events: ["repository.create"] });
  lab.createRepository("alice", "client-a", "r1");
  const first = await deliverDueWebhooks(lab, { nowMs: () => now.value, fetchImpl: okFetch(503) });
  assert.equal(first.rescheduled, 1);
  // Not due yet at +59 s; due at +60 s.
  assert.equal((await deliverDueWebhooks(lab, { nowMs: () => now.value + 59_000, fetchImpl: okFetch(200) })).attempted, 0);
  const second = await deliverDueWebhooks(lab, { nowMs: () => now.value + 60_000, fetchImpl: okFetch(200) });
  assert.equal(second.delivered, 1);
  assert.equal(lab.dueWebhookDeliveries(now.value + 10 * 60_000).length, 0);
});

test("a non-retryable answer drops the delivery at once", async () => {
  const now = { value: T0 };
  const lab = setup(now);
  lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/gone", events: ["repository.create"] });
  lab.createRepository("alice", "client-a", "r2");
  const summary = await deliverDueWebhooks(lab, { nowMs: () => now.value, fetchImpl: okFetch(404) });
  assert.equal(summary.dropped, 1);
  assert.equal(lab.dueWebhookDeliveries(now.value + 86_400_000).length, 0);
});

test("a delivery stops after the policy's final attempt", async () => {
  const now = { value: T0 };
  const lab = setup(now);
  lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/down", events: ["repository.create"] });
  lab.createRepository("alice", "client-a", "r3");
  let t = now.value;
  let dropped = false;
  for (let i = 0; i < 10 && !dropped; i++) {
    const s = await deliverDueWebhooks(lab, { nowMs: () => t, fetchImpl: okFetch(500) });
    if (s.dropped === 1) dropped = true;
    t += 13 * 60 * 60_000;
  }
  assert.equal(dropped, true);
  assert.equal(lab.dueWebhookDeliveries(t + 86_400_000).length, 0);
});

test("deleting an endpoint discards its pending deliveries", () => {
  const now = { value: T0 };
  const lab = setup(now);
  const hook = lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/del", events: ["repository.create"] });
  lab.createRepository("alice", "client-a", "r4");
  lab.deleteWebhook("alice", "client-a", hook.hook.id);
  assert.equal(lab.dueWebhookDeliveries(now.value + 86_400_000).length, 0);
});

test("the pending queue keeps only the newest deliveries", () => {
  const item = (i: number) => ({ id: `d${i}`, hookId: "h", event: "push" as const, data: {}, attempts: 0, nextAt: "2026-12-03T06:00:00.000Z", createdAt: "2026-12-03T06:00:00.000Z" });
  const full = Array.from({ length: WEBHOOK_QUEUE_MAX }, (_, i) => item(i));
  const next = appendPendingDeliveries(full, [item(WEBHOOK_QUEUE_MAX)]);
  assert.equal(next.length, WEBHOOK_QUEUE_MAX);
  assert.equal(next[0]!.id, "d1");
  assert.equal(next.at(-1)!.id, `d${WEBHOOK_QUEUE_MAX}`);
});
