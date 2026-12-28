// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ActionAuditLog } from "./ontology-actions.ts";

const base = () => ({
  at: "2026-12-28T00:00:00Z",
  tenant_id: "t1",
  actor: "u1",
  agent: "a1",
  action: "file.share",
  action_version: 1,
  target: "file:1",
  outcome: "applied" as const,
  params: { to: "x" } as Record<string, string>,
  changes: [],
  reasons: [],
});

test("audit entries are frozen and detached from caller input and list copies", () => {
  const log = new ActionAuditLog();
  const input = base();
  const entry = log.append(input);
  input.params.to = "tampered";
  assert.equal(entry.params.to, "x");
  assert.throws(() => {
    (entry as { actor: string }).actor = "evil";
  }, TypeError);
  assert.throws(() => {
    (entry.params as Record<string, string>).to = "evil";
  }, TypeError);
  log.list().pop();
  assert.equal(log.length, 1);
  assert.deepEqual(log.verify(), { ok: true });
});
