import assert from "node:assert/strict";
import test from "node:test";
import { curvatureFeatures, registerPointToPoint, rigidAlign } from "./mapping/icp.ts";
import { decodeLidar } from "./mapping/lidar.ts";
import { flattenPose, matrixToYpr, transformPoint, yprToMatrix, type Pose, type Vec3 } from "./mapping/math.ts";
import { OccupancyMap } from "./mapping/octree.ts";
import { avoidanceHook, decodeSonar, SonarFilter } from "./mapping/sonar.ts";
import { toPcd, toPly } from "./mapping/export.ts";
import { integrateLidar, integrateSonar, parseStoredMap, publishStored } from "./mapping/archive.ts";
import { summarizeMcap } from "./mcap.ts";

const pose = (yaw = 0, x = 0, y = 0, z = 0): Pose => ({ position: { x, y, z }, yaw, pitch: 0, roll: 0 });

function corner(): Vec3[] {
  const points: Vec3[] = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
    const a = 0.5 + i * 0.5;
    const b = 0.5 + j * 0.5;
    points.push({ x: 0.25, y: a, z: b }, { x: a, y: 0.25, z: b }, { x: a, y: b, z: 0.25 });
  }
  return points;
}

test("pose matrices round-trip and move a point east under yaw", () => {
  const angles = { yaw: 0.4, pitch: -0.2, roll: 0.15 };
  const back = matrixToYpr(yprToMatrix(angles.yaw, angles.pitch, angles.roll));
  assert.ok(Math.abs(back.yaw - angles.yaw) < 1e-9);
  assert.ok(Math.abs(back.pitch - angles.pitch) < 1e-9);
  assert.ok(Math.abs(back.roll - angles.roll) < 1e-9);
  const moved = transformPoint(pose(Math.PI / 2, 1, 2, 3), { x: 1, y: 0, z: 0 });
  assert.ok(Math.abs(moved.x - 1) < 1e-9);
  assert.ok(Math.abs(moved.y - 3) < 1e-9);
  assert.ok(Math.abs(moved.z - 3) < 1e-9);
});

test("Horn alignment recovers a known rigid motion", () => {
  const source = corner();
  const truth = pose(0.2, 0.4, -0.3, 0.1);
  const target = source.map((point) => transformPoint(truth, point));
  const rigid = rigidAlign(source, target);
  const check = source[10]!;
  const aligned = {
    x: rigid.rotation[0]![0]! * check.x + rigid.rotation[0]![1]! * check.y + rigid.rotation[0]![2]! * check.z + rigid.translation.x,
    y: rigid.rotation[1]![0]! * check.x + rigid.rotation[1]![1]! * check.y + rigid.rotation[1]![2]! * check.z + rigid.translation.y,
    z: rigid.rotation[2]![0]! * check.x + rigid.rotation[2]![1]! * check.y + rigid.rotation[2]![2]! * check.z + rigid.translation.z,
  };
  const expected = target[10]!;
  assert.ok(Math.hypot(aligned.x - expected.x, aligned.y - expected.y, aligned.z - expected.z) < 1e-6);
});

test("ICP registers a shifted corner scan", () => {
  const source = corner();
  const truth = pose(5 * Math.PI / 180, 0.3, -0.15, 0.05);
  const target = source.map((point) => transformPoint(truth, point));
  const fitted = registerPointToPoint(source, target, pose());
  assert.equal(fitted.converged, true);
  assert.ok(Math.abs(fitted.pose.position.x - 0.3) < 0.05, `x ${fitted.pose.position.x}`);
  assert.ok(Math.abs(fitted.pose.position.y + 0.15) < 0.05, `y ${fitted.pose.position.y}`);
  assert.ok(Math.abs(fitted.pose.position.z - 0.05) < 0.05, `z ${fitted.pose.position.z}`);
  assert.ok(Math.abs(fitted.pose.yaw - 5 * Math.PI / 180) < 0.02, `yaw ${fitted.pose.yaw}`);
});

test("curvature marks a radial spike as an edge and the arc as planar", () => {
  const ring: Vec3[] = [];
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * Math.PI * 2;
    const radius = i === 6 ? 4 : 2;
    ring.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle), z: 0 });
  }
  const features = curvatureFeatures(ring);
  assert.ok(features.edges.some((point) => Math.hypot(point.x, point.y) > 3));
  assert.ok(features.planes.length > 0);
  assert.ok(features.planes.every((point) => Math.hypot(point.x, point.y) < 2.5));
});

test("vendor-style LiDAR frames become sensor-frame metres and reject garbage", () => {
  const base = { sensorId: "lidar-1", timestampMs: 1000, pose: flattenPose(pose(0, 0, 0, 1)), datum: null };
  const generic = decodeLidar({ ...base, model: "generic", points: [[5, 0, 0], [0.01, 0, 0], [80, 0, 0]] });
  assert.equal(generic.points.length, 1);
  assert.ok(Math.abs(generic.points[0]!.position.x - 5) < 1e-9);
  const velodyne = decodeLidar({ ...base, model: "velodyne", returns: [{ azimuthDeg: 90, elevationDeg: 0, rangeM: 4, intensity: 12 }] });
  assert.ok(Math.abs(velodyne.points[0]!.position.y - 4) < 1e-9);
  const ouster = decodeLidar({ ...base, model: "ouster", beamAltitudeDeg: [0], returns: [{ ring: 0, azimuthDeg: 0, rangeMm: 6000, intensity: null }] });
  assert.ok(Math.abs(ouster.points[0]!.position.x - 6) < 1e-9);
  const livox = decodeLidar({ ...base, model: "livox", points: [{ xMm: 2500, yMm: 0, zMm: 500, reflectivity: 40, offsetUs: 120 }] });
  assert.equal(livox.points[0]!.offsetUs, 120);
  assert.ok(Math.abs(livox.points[0]!.position.z - 0.5) < 1e-9);
  assert.throws(() => decodeLidar({ ...base, model: "generic", points: [[Number.NaN, 0, 0]] }), /Invalid x/);
  assert.throws(() => decodeLidar({ ...base, model: "generic", points: [[1, 0, 0]], extra: true }), /Unknown LiDAR field/);
});

test("a wall return occupies the end cell and frees the ray", () => {
  const map = new OccupancyMap(1, 6);
  map.insertRay({ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, true, "unit-1");
  assert.ok(map.probabilityAt({ x: 5, y: 0, z: 0 }) > 0.5);
  assert.ok(map.probabilityAt({ x: 2.5, y: 0, z: 0 }) < 0.5);
  assert.deepEqual(map.occupied()[0]!.vehicles, ["unit-1"]);
  assert.equal(map.observed({ x: 40, y: 40, z: 40 }), false);
});

test("two drones fuse log-odds on a shared wall", () => {
  const wall = (vehicle: string) => {
    const map = new OccupancyMap(1, 6);
    map.insertRay({ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, true, vehicle);
    return map;
  };
  const fused = wall("alpha");
  const before = fused.logOddsAt({ x: 5, y: 0, z: 0 });
  fused.absorb(wall("bravo"), "bravo");
  assert.ok(fused.logOddsAt({ x: 5, y: 0, z: 0 }) > before);
  assert.deepEqual(fused.occupied()[0]!.vehicles.sort(), ["alpha", "bravo"]);
});

test("occupied centres export as ASCII PCD and PLY", () => {
  const map = new OccupancyMap(1, 6);
  map.insertRay({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, true, "unit-1");
  const points = map.occupied().map((cell) => cell.center);
  const pcd = toPcd(points);
  const ply = toPly(points);
  assert.match(pcd, /DATA ascii/);
  assert.match(pcd, /FIELDS x y z/);
  assert.match(ply, /end_header/);
  assert.ok(pcd.includes(points[0]!.x.toFixed(6)));
  assert.ok(ply.includes(points[0]!.y.toFixed(6)));
});

test("sonar median filter drops a multipath spike and keeps the steady range", () => {
  const filter = new SonarFilter({ minRangeM: 0.05, maxJumpM: 0.8, window: 5 });
  const frame = (rangeM: number) => decodeSonar({
    kind: "ultrasonic", sensorId: "sonar-1", timestampMs: 1, pose: flattenPose(pose(0, 0, 0, 1)), datum: null,
    beams: [{ id: "forward", azimuthDeg: 0, elevationDeg: 0, rangeM, maxRangeM: 6 }],
  });
  for (const range of [1, 1.02, 1.01]) assert.equal(filter.apply(frame(range)).beams.length, 1);
  assert.equal(filter.apply(frame(4.5)).beams.length, 0);
  const kept = filter.apply(frame(1.03));
  assert.equal(kept.beams.length, 1);
  assert.ok(Math.abs(kept.beams[0]!.rangeM - 1.02) < 0.05);
});

test("landing and close-quarters advisories do not grant control or approval", () => {
  const down = decodeSonar({
    kind: "ultrasonic", sensorId: "sonar-1", timestampMs: 5, pose: flattenPose(pose(0, 0, 0, 1)), datum: null,
    beams: [
      { id: "down", azimuthDeg: 0, elevationDeg: -90, rangeM: 0.4, maxRangeM: 6 },
      { id: "forward", azimuthDeg: 0, elevationDeg: 0, rangeM: 1.1, maxRangeM: 6 },
    ],
  });
  const landing = avoidanceHook("unit-1", "landing", down);
  assert.equal(landing.recommendation, "abort-landing");
  assert.equal(landing.controlAuthority, false);
  assert.equal(landing.engagement, "none");
  assert.equal(landing.needsApproval, true);
  assert.equal(landing.operatorApprovalRequired, true);
  assert.equal("command" in landing, false);
  const close = avoidanceHook("unit-1", "close-quarters", down);
  assert.equal(close.recommendation, "hold");
  assert.ok(close.obstacles.some((item) => item.class === "close-quarters"));
  const cruise = avoidanceHook("unit-1", "cruise", decodeSonar({
    kind: "generic", sensorId: "sonar-1", timestampMs: 6, pose: flattenPose(pose()), datum: null,
    beams: [{ id: "forward", azimuthDeg: 0, elevationDeg: 0, rangeM: 5.5, maxRangeM: 6 }],
  }));
  assert.equal(cruise.recommendation, "clear");
  assert.equal(cruise.obstacles.length, 0);
});

test("sonar returns occupy the same map as LiDAR", () => {
  const ctx = { product: "daemon", vehicle: "unit-1", registrationCommit: "a".repeat(64), log: "scan-1", updatedAt: "2026-12-12T00:00:00.000Z" };
  const lidar = integrateLidar(null, {
    model: "generic", sensorId: "lidar-1", timestampMs: 10, pose: flattenPose(pose(0, 0, 0, 1)), datum: { originLat: 38.9, originLon: -77.2, originAltM: 50 },
    points: [[4, 0, 0], [4, 0.4, 0], [4, -0.4, 0]],
  }, ctx);
  assert.ok(lidar.occupied >= 1);
  assert.equal(lidar.stored.controlAuthority, false);
  assert.equal(lidar.stored.engagement, "none");
  const sonar = integrateSonar(lidar.stored, {
    kind: "ultrasonic", sensorId: "sonar-1", timestampMs: 20, pose: flattenPose(pose(0, 0, 0, 1)), datum: null,
    beams: [{ id: "down", azimuthDeg: 0, elevationDeg: -90, rangeM: 0.4, maxRangeM: 6 }],
  }, "landing", { ...ctx, log: "sonar-1" });
  assert.equal(sonar.advisory.recommendation, "abort-landing");
  assert.equal(sonar.advisory.needsApproval, true);
  assert.ok(sonar.occupied >= lidar.occupied);
  assert.equal(sonar.stored.datum?.originLat, 38.9);
  assert.equal(sonar.stored.nav?.lastMeasurement, "altitude");
  assert.ok((sonar.stored.nav?.sigma95M ?? 0) > 0);
});

test("ICP motion between scans is a gated velocity update", () => {
  const ctx = { product: "daemon", vehicle: "unit-1", registrationCommit: "d".repeat(64), log: "scan", updatedAt: "2026-12-12T00:00:00.000Z" };
  const datum = { originLat: 38.9, originLon: -77.2, originAltM: 50 };
  const cloud = corner().map((point) => [point.x, point.y, point.z]);
  const first = integrateLidar(null, {
    model: "generic", sensorId: "lidar-1", timestampMs: 1_000, pose: flattenPose(pose(0, 0, 0, 1)), datum, points: cloud,
  }, ctx);
  assert.equal(first.stored.nav?.lastMeasurement, null);
  const second = integrateLidar(first.stored, {
    model: "generic", sensorId: "lidar-1", timestampMs: 2_000, pose: flattenPose(pose(0, 0.4, 0, 1)), datum, points: cloud,
  }, { ...ctx, log: "scan-2" });
  assert.equal(second.converged, true);
  assert.equal(second.stored.nav?.lastMeasurement, "velocity:icp");
  assert.ok(second.stored.nav?.lastGain && second.stored.nav.lastGain.length >= 4);
  const vx = second.stored.nav?.x[3] ?? 0;
  assert.ok(Math.abs(vx - 0.4) < 0.15, `vx ${vx}`);
  const roundTrip = parseStoredMap(JSON.stringify(second.stored));
  assert.equal(roundTrip.nav?.lastMeasurement, "velocity:icp");
  const bundle = publishStored([roundTrip], "2026-12-12T00:00:02.000Z");
  const position = bundle.odin.reports.find((report) => report.kind === "position");
  assert.ok(position?.detail.includes("sigma95="));
  assert.equal(position?.gnssDenied, true);
  assert.equal(position?.navState, "nominal");
  assert.ok(bundle.navMcapBase64);
  const summary = summarizeMcap(Buffer.from(bundle.navMcapBase64, "base64"));
  assert.deepEqual(summary.channels.map((channel) => channel.topic), ["/nav/pose", "/nav/covariance", "/nav/kalman_gain"]);
  assert.equal(summary.engagement, "none");
});
