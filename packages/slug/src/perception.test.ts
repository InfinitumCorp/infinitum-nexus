import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeSonar, OccupancyMap, selectLandingSite, SonarFilter } from "@infinitum/drone-backend";
import { classifyGround, columnHeights, correctWithIcp, decodeAndIntegrate, groundAvoidance, traversabilityCost } from "./perception.ts";
import type { Column } from "./perception.ts";

const LIMITS = { maxSlopeDeg: 15, maxStepM: 0.3, maxDropM: 0.4 };

test("LiDAR occupancy feeds ground step and negative-obstacle classes", () => {
  const map = new OccupancyMap(0.5, 6);
  const inserted = decodeAndIntegrate(map, {
    model: "generic",
    sensorId: "lidar-1",
    timestampMs: 1,
    pose: { x: 0, y: 0, z: 1, yaw: 0, pitch: 0, roll: 0 },
    datum: null,
    points: [[2, 0, -1], [2.5, 0, -1]],
  }, "SLUG-001");
  assert.ok(inserted >= 1);
  assert.ok(map.occupied().length >= 1);
  const columns = new Map<string, Column>([
    ["0,0", { ix: 0, iy: 0, z: 0 }],
    ["1,0", { ix: 1, iy: 0, z: 0 }],
    ["2,0", { ix: 2, iy: 0, z: 0 }],
    ["1,1", { ix: 1, iy: 1, z: 0 }],
    ["1,-1", { ix: 1, iy: -1, z: 0 }],
  ]);
  const flat = classifyGround(columns, 1, 0, 0.5, LIMITS);
  assert.equal(flat.reason, "clear");
  assert.equal(traversabilityCost(flat) < 5, true);
  columns.set("2,0", { ix: 2, iy: 0, z: 1 });
  const step = classifyGround(columns, 1, 0, 0.5, LIMITS);
  assert.equal(step.reason, "step");
  assert.equal(traversabilityCost(step), Infinity);
  columns.set("2,0", { ix: 2, iy: 0, z: 0 });
  columns.set("1,0", { ix: 1, iy: 0, z: -1 });
  assert.equal(classifyGround(columns, 0, 0, 0.5, LIMITS).reason, "negative");
  assert.equal(classifyGround(columns, 4, 4, 0.5, LIMITS).reason, "unobserved");
  const advice = selectLandingSite(map, { position: { x: 0, y: 0, z: 1 }, yaw: 0, pitch: 0, roll: 0 });
  assert.equal(advice.engagement, "none");
  assert.equal(advice.advisoryOnly, true);
  assert.ok(columnHeights(map).size >= 1);
});

test("sonar near field advises hold and a jump is filtered", () => {
  const frame = (rangeM: number) => decodeSonar({
    kind: "ultrasonic",
    sensorId: "sonar-1",
    timestampMs: 1,
    pose: { x: 0, y: 0, z: 0.4, yaw: 0, pitch: 0, roll: 0 },
    datum: null,
    beams: [{ id: "fwd", azimuthDeg: 0, elevationDeg: 0, rangeM, maxRangeM: 5 }],
  });
  const advice = groundAvoidance("SLUG-001", frame(0.4));
  assert.equal(advice.recommendation, "hold");
  assert.equal(advice.controlAuthority, false);
  assert.equal(advice.engagement, "none");
  const filterFrame = frame(1);
  const filter = new SonarFilter({ minRangeM: 0.05, maxJumpM: 0.3, window: 5 });
  filter.apply(filterFrame);
  filter.apply(filterFrame);
  filter.apply(filterFrame);
  assert.equal(filter.apply(frame(4)).beams.length, 0);
});

test("ICP registration is available for a GNSS-denied correction", () => {
  const cloud = Array.from({ length: 8 }, (_, index) => ({ x: index, y: 0, z: 0 }));
  const prior = { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
  const first = correctWithIcp(null, cloud, prior);
  assert.equal(first.converged, true);
  assert.equal(first.iterations, 0);
  const second = correctWithIcp(first.cloud, cloud, prior);
  assert.equal(typeof second.converged, "boolean");
  assert.ok(Number.isFinite(second.pose.position.x));
});
