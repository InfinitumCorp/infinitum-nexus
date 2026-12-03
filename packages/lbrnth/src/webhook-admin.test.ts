import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { WEBHOOK_MAX_PER_ORG, validWebhookEvents, validWebhookUrl } from "./webhook-admin.ts";

function setup() {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    limits: {},
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date("2026-12-03T06:00:00Z"),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  return lab;
}

const expectCode = (code: LabyrinthError["code"]) => (err: unknown) => err instanceof LabyrinthError && err.code === code;

test("an administrator registers a webhook and gets its secret once", () => {
  const lab = setup();
  const created = lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/labyrinth", events: ["push", "commit_status"] });
  assert.equal(created.hook.url, "https://hooks.example.com/labyrinth");
  assert.deepEqual(created.hook.events, ["push", "commit_status"]);
  assert.equal(Buffer.from(created.secret, "base64").length, 32);
  assert.equal("secret" in created.hook, false);
  const listed = lab.webhooks("alice", "client-a");
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.id, created.hook.id);
  assert.equal(JSON.stringify(listed).includes(created.secret), false, "listing must never reveal the secret");
});

test("each endpoint gets its own secret", () => {
  const lab = setup();
  const a = lab.createWebhook("alice", "client-a", { url: "https://one.example.com/h", events: ["push"] });
  const b = lab.createWebhook("alice", "client-a", { url: "https://two.example.com/h", events: ["push"] });
  assert.notEqual(a.secret, b.secret);
  assert.notEqual(a.hook.id, b.hook.id);
});

test("delete removes the endpoint and an unknown id is not found", () => {
  const lab = setup();
  const created = lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/x", events: ["commit_status"] });
  assert.deepEqual(lab.deleteWebhook("alice", "client-a", created.hook.id), { deleted: true, id: created.hook.id });
  assert.equal(lab.webhooks("alice", "client-a").length, 0);
  assert.throws(() => lab.deleteWebhook("alice", "client-a", created.hook.id), expectCode("not_found"));
  assert.throws(() => lab.deleteWebhook("alice", "client-a", ""), expectCode("invalid"));
});

test("URLs that the delivery policy refuses are refused before anything is stored", () => {
  const lab = setup();
  const bad = [
    "http://hooks.example.com/x",
    "https://user:pass@hooks.example.com/x",
    "https://127.0.0.1/x",
    "https://10.0.0.5/x",
    "https://hooks.example.com:8443/x",
    "https://localhost/x",
    "not a url",
  ];
  for (const url of bad) {
    assert.throws(() => lab.createWebhook("alice", "client-a", { url, events: ["push"] }), expectCode("invalid"), url);
  }
  assert.equal(lab.webhooks("alice", "client-a").length, 0);
});

test("only known, unique events are accepted", () => {
  const lab = setup();
  assert.throws(() => lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/x", events: [] }), expectCode("invalid"));
  assert.throws(() => lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/x", events: ["admin.everything"] }), expectCode("invalid"));
  assert.throws(() => lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/x", events: ["push", "push"] }), expectCode("invalid"));
  assert.throws(() => lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/x", events: "push" }), expectCode("invalid"));
  assert.deepEqual(validWebhookEvents(["repository.create"]), ["repository.create"]);
});

test("the same URL cannot be registered twice and the count is capped", () => {
  const lab = setup();
  lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/dup", events: ["push"] });
  assert.throws(() => lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/dup", events: ["push"] }), expectCode("conflict"));
  for (let i = 1; i < WEBHOOK_MAX_PER_ORG; i++) {
    lab.createWebhook("alice", "client-a", { url: `https://hooks${i}.example.com/x`, events: ["push"] });
  }
  assert.throws(() => lab.createWebhook("alice", "client-a", { url: "https://last.example.com/x", events: ["push"] }), expectCode("capacity"));
});

test("writers and readers cannot manage webhooks", () => {
  const lab = setup();
  lab.setMember("alice", "client-a", "carol", "writer");
  lab.setMember("alice", "client-a", "dave", "reader");
  assert.throws(() => lab.createWebhook("carol", "client-a", { url: "https://hooks.example.com/x", events: ["push"] }), expectCode("forbidden"));
  assert.throws(() => lab.webhooks("dave", "client-a"), expectCode("forbidden"));
  assert.throws(() => lab.deleteWebhook("carol", "client-a", "any"), expectCode("forbidden"));
});

test("one organization cannot read, create or delete another organization's webhooks", () => {
  const lab = setup();
  const hook = lab.createWebhook("alice", "client-a", { url: "https://hooks.example.com/a", events: ["push"] });
  assert.throws(() => lab.webhooks("bob", "client-a"), expectCode("forbidden"));
  assert.throws(() => lab.deleteWebhook("bob", "client-a", hook.hook.id), expectCode("forbidden"));
  assert.throws(() => lab.createWebhook("bob", "client-a", { url: "https://hooks.example.com/b", events: ["push"] }), expectCode("forbidden"));
  assert.deepEqual(lab.webhooks("bob", "client-b"), []);
  assert.equal(lab.webhooks("alice", "client-a").length, 1);
});

test("validation helpers reject non-string URLs and report safe messages", () => {
  assert.throws(() => validWebhookUrl(42), /Webhook URL is required/);
  assert.equal(validWebhookUrl("https://hooks.example.com/x"), "https://hooks.example.com/x");
});
