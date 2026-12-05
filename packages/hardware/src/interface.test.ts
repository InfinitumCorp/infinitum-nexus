import { test } from "node:test";
import assert from "node:assert/strict";
import { task, telemetry } from "./interface.ts";

test("task and telemetry", () => {
  const t = task("ORBIS", "scan");
  const tel = telemetry(t.id, "ok", { range: 100 });
  assert.equal(tel.taskId, t.id);
});

test("tasks made in the same millisecond get distinct ids", () => {
  const a = task("ORBIS", "scan");
  const b = task("ORBIS", "scan");
  assert.notEqual(a.id, b.id);
  assert.match(a.id, /^hw_\d+_[0-9a-f]{8}$/);
});
