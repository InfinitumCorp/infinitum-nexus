import assert from "node:assert/strict";
import test from "node:test";
import { decodeSpacePacket } from "./ccsds.ts";
import { OccupancyMap } from "./mapping/octree.ts";
import { selectLandingSite, slopeDegrees } from "./mapping/landing.ts";
import { registerPointToPlane } from "./mapping/point-to-plane.ts";
import { transformPoint, type Pose, type Vec3 } from "./mapping/math.ts";

function corner(): Vec3[] {
  const points: Vec3[] = [];
  for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
    const a = 0.6 + i * 0.55;
    const b = 0.6 + j * 0.55;
    points.push({ x: 0.3, y: a, z: b }, { x: a, y: 0.3, z: b }, { x: a, y: b, z: 0.3 });
  }
  return points;
}

test("Zevenbergen-Thorne slope matches the Stereo Pipeline centered difference", () => {
  assert.equal(slopeDegrees(1, 1, 1, 1, 1), 0);
  const ramp = slopeDegrees(0, 1, 0, 0, 1);
  assert.ok(Math.abs(ramp - Math.atan(0.5) * 180 / Math.PI) < 1e-9);
  assert.throws(() => slopeDegrees(0, 0, 0, 0, 0), /cell/);
});

test("a flat occupancy patch is a landing candidate and a ramp is not a command", () => {
  const flat: Array<[number, number, number, number]> = [];
  for (let ix = 30; ix <= 34; ix++) for (let iy = 30; iy <= 34; iy++) flat.push([ix, iy, 32, 1.2]);
  const pose: Pose = { position: { x: 0, y: 0, z: 2 }, yaw: 0, pitch: 0, roll: 0 };
  const site = selectLandingSite(OccupancyMap.fromVoxels(1, 6, flat, "unit-1"), pose);
  assert.equal(site.recommendation, "candidate");
  assert.ok((site.slopeDeg ?? 99) < 1);
  assert.equal(site.controlAuthority, false);
  assert.equal(site.needsApproval, true);
  assert.equal(site.engagement, "none");
  const ramp: Array<[number, number, number, number]> = [];
  for (let ix = 30; ix <= 34; ix++) for (let iy = 30; iy <= 34; iy++) ramp.push([ix, iy, 20 + (ix - 30) * 2, 1.2]);
  const steep = selectLandingSite(OccupancyMap.fromVoxels(1, 6, ramp, "unit-1"), pose, 12);
  assert.equal(steep.recommendation, "no-site");
  assert.equal(steep.controlAuthority, false);
});

test("point-to-plane ICP recovers a small rigid motion of a corner", () => {
  const source = corner();
  const truth: Pose = { position: { x: 0.12, y: -0.08, z: 0.04 }, yaw: 2 * Math.PI / 180, pitch: 0, roll: 0 };
  const target = source.map((point) => transformPoint(truth, point));
  const fitted = registerPointToPlane(source, target, { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 });
  assert.equal(fitted.converged, true, `fitness ${fitted.fitnessM} inliers ${fitted.inliers}`);
  assert.ok(Math.abs(fitted.pose.position.x - 0.12) < 0.05, `x ${fitted.pose.position.x}`);
  assert.ok(Math.abs(fitted.pose.position.y + 0.08) < 0.05, `y ${fitted.pose.position.y}`);
  assert.ok(Math.abs(fitted.pose.yaw - truth.yaw) < 0.03, `yaw ${fitted.pose.yaw}`);
});

test("CCSDS telemetry headers decode and command packets are refused", () => {
  const telemetry = Uint8Array.from([0x00, 0x2a, 0xc0, 0x07, 0x00, 0x03, 1, 2, 3, 4, 9]);
  const packet = decodeSpacePacket(telemetry);
  assert.equal(packet.type, "telemetry");
  assert.equal(packet.apid, 42);
  assert.equal(packet.sequenceCount, 7);
  assert.equal(packet.sequenceFlags, 3);
  assert.equal(packet.packetBytes, 10);
  assert.deepEqual([...packet.payload], [1, 2, 3, 4]);
  assert.equal(packet.controlAuthority, false);
  assert.equal(packet.engagement, "none");
  const command = Uint8Array.from([0x10, 0x2a, 0xc0, 0x00, 0x00, 0x00]);
  assert.throws(() => decodeSpacePacket(command), /command/);
  assert.throws(() => decodeSpacePacket(Uint8Array.from([0, 1, 2])), /6–4096|6-4096/);
});
