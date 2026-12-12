import assert from "node:assert/strict";
import { test } from "node:test";
import { CallsignRegistry, formatCallsign, isCallsign } from "./callsign.ts";

test("callsigns are SLUG-001 through SLUG-999 and are issued once", () => {
  assert.equal(formatCallsign(1), "SLUG-001");
  assert.equal(formatCallsign(999), "SLUG-999");
  assert.equal(isCallsign("SLUG-001"), true);
  assert.equal(isCallsign("SLUG-1"), false);
  assert.throws(() => formatCallsign(0), /1–999/);
  const registry = new CallsignRegistry();
  assert.equal(registry.issue(7), "SLUG-007");
  assert.equal(registry.has("SLUG-007"), true);
  assert.throws(() => registry.issue(7), /already registered/);
});
