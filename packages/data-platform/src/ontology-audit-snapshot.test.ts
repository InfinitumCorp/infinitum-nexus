// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ActionAuditLog, ActionError } from "./ontology-actions.ts";

function build(n: number): ActionAuditLog {
  const log = new ActionAuditLog();
  for (let i = 0; i < n; i++) {
    log.append({ at: `2026-12-28T00:00:0${i}.000Z`, tenant_id: "t1", target: `obj-${i}`, outcome: "applied" } as never);
  }
  return log;
}

test("audit snapshot: reordered entries are rejected on load", () => {
  const snap = build(3).toJSON();
  [snap.entries[0], snap.entries[1]] = [snap.entries[1]!, snap.entries[0]!];
  assert.throws(() => ActionAuditLog.fromJSON(snap), ActionError);
});

test("audit snapshot: removing a middle entry is rejected as a sequence gap", () => {
  const snap = build(3).toJSON();
  snap.entries.splice(1, 1);
  assert.throws(() => ActionAuditLog.fromJSON(snap), /corrupt at entry 1/);
});

test("audit snapshot: truncating the tail is caught by the head check", () => {
  const snap = build(3).toJSON();
  snap.entries.pop();
  assert.throws(() => ActionAuditLog.fromJSON(snap), /head does not match/);
});

test("audit snapshot: intact round-trip keeps head and verifies", () => {
  const log = build(3);
  const back = ActionAuditLog.fromJSON(JSON.parse(JSON.stringify(log.toJSON())));
  assert.equal(back.head(), log.head());
  assert.deepEqual(back.verify(), { ok: true });
});
