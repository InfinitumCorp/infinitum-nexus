import assert from "node:assert/strict";
import { test } from "node:test";
import { AuditLog, geofenceStatus, releaseCasevac, speedLimitMs, Watchdog } from "./safety.ts";

const FENCE = [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }];

test("audit log is append-only", () => {
  const log = new AuditLog();
  log.record({ atMs: 1, callsign: "SLUG-001", from: "idle", to: "mission-loaded", reason: "loaded" });
  const copy = log.entries();
  copy[0]!.reason = "tampered";
  assert.equal(log.entries()[0]!.reason, "loaded");
  assert.equal(log.entries().length, 1);
});

test("watchdog trips only after the timeout", () => {
  const watchdog = new Watchdog(1_000);
  assert.equal(watchdog.kick(0), "ok");
  assert.equal(watchdog.kick(1_000), "ok");
  assert.equal(watchdog.kick(2_500), "expired");
});

test("geofence and personnel speed", () => {
  assert.equal(geofenceStatus({ x: 0, y: 0 }, FENCE), "inside");
  assert.equal(geofenceStatus({ x: 11, y: 0 }, FENCE), "outside");
  assert.equal(geofenceStatus({ x: 8, y: 0 }, FENCE), "inside");
  assert.equal(geofenceStatus({ x: 8, y: 0 }, FENCE, 3), "outside");
  assert.equal(speedLimitMs(2.5, { x: 0, y: 0 }, [{ x: 3, y: 0 }], 8, 0.5), 0.5);
  assert.equal(speedLimitMs(2.5, { x: 0, y: 0 }, [{ x: 20, y: 0 }], 8, 0.5), 2.5);
});

test("CASEVAC release needs two distinct operators", () => {
  assert.equal(releaseCasevac([{ operatorId: "a" }]).ok, false);
  assert.equal(releaseCasevac([{ operatorId: "a" }, { operatorId: "a" }]).ok, false);
  assert.equal(releaseCasevac([{ operatorId: "a" }, { operatorId: "b" }]).ok, true);
});
