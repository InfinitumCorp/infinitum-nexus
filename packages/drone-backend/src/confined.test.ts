import { test } from "node:test";
import assert from "node:assert/strict";
import { surveyConfined } from "./mapping/confined.ts";

const pose = { x: 1.5, y: 2, z: 0.8, yaw: 0, pitch: 0, roll: 0 };

function survey(extra: Record<string, unknown> = {}, clearanceM = 1.2) {
  return surveyConfined({
    vehicle: "unit-1",
    survey: {
      task: "map_interior",
      operatorId: "op-1",
      timestampMs: 1_000,
      pose,
      clearanceM,
      sensorId: "lidar-1",
      ...extra,
    },
  });
}

test("a confined survey coasts without GNSS and stays advisory", () => {
  const result = survey();
  assert.equal(result.gnss, "denied");
  assert.equal(result.nav.gnssDenied, true);
  assert.equal(result.nav.lastMeasurement, null);
  assert.equal(result.recommendation, "clear");
  assert.equal(result.engagement, "none");
  assert.equal(result.controlAuthority, false);
  assert.equal(result.transport, "none");
  assert.equal(result.odin.reports.length, 0);
  assert.equal(result.localArgus.detections[0]!.label, "vehicle");
  assert.equal(result.approved, true);
});

test("an entrance datum publishes ODIN and ARGUS records that are not threats", () => {
  const result = survey({ datum: { originLat: 55.75, originLon: 37.62, originAltM: 150 } });
  assert.equal(result.odin.reports[0]!.kind, "position");
  assert.equal(result.odin.reports[0]!.callsign, "unit-1");
  assert.equal(result.odin.reports[0]!.gnssDenied, true);
  assert.ok(result.odin.reports.every((report) => report.kind !== "contact" || (report.confidence ?? 1) <= 0.5));
  assert.ok(result.argus.observations.every((row) => row.is_potential_threat === false && row.spectrum_anomaly === false));
  assert.ok(result.argus.observations.some((row) => row.raw_class === "vehicle"));
});

test("short clearance holds and still does not command the vehicle", () => {
  const result = survey({}, 0.2);
  assert.equal(result.recommendation, "hold");
  assert.equal(result.controlAuthority, false);
  assert.equal(result.localArgus.detections.some((row) => row.label === "obstacle"), true);
});

test("ICP velocity is applied between two interior poses and GNSS is still not a measurement", () => {
  const result = survey({
    timestampMs: 2_000,
    previous: { timestampMs: 1_000, pose: { x: 1, y: 2, z: 0.8, yaw: 0, pitch: 0, roll: 0 } },
  });
  assert.equal(result.nav.lastMeasurement, "velocity:icp");
  assert.notEqual(result.nav.lastMeasurement, "gnss");
});

test("signal sniffing and a missing operator are refused before a report exists", () => {
  assert.throws(() => survey({ task: "signal_sniff" }), /does not accept signal_sniff/);
  assert.throws(() => survey({ operatorId: "" }), /Operator approval/);
  assert.throws(() => survey({ datum: { originLat: 91, originLon: 0, originAltM: 0 } }), /WGS84/);
});
