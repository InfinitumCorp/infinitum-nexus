import assert from "node:assert/strict";
import test from "node:test";
import {
  createVehicleFilter,
  navHealth,
  navigationMargins,
  predict,
  updateAirspeed,
  updateAltitude,
  updateGnss,
  updateHeading,
  updateVelocity,
  wrapAngle,
  type VehicleFilter,
} from "./vehicle.ts";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function positionError(filter: VehicleFilter, x: number, y: number): number {
  return Math.hypot(filter.x[0]! - x, filter.x[1]! - y);
}

test("wrap keeps heading on (-pi, pi]", () => {
  assert.ok(Math.abs(wrapAngle(Math.PI + 0.2) + Math.PI - 0.2) < 1e-12);
  assert.ok(Math.abs(wrapAngle(-Math.PI - 0.2) - (Math.PI - 0.2)) < 1e-12);
});

test("Joseph update stays symmetric and a position fix shrinks variance", () => {
  const start = createVehicleFilter({
    axes: 2,
    position: [0, 0],
    positionVariance: 25,
    velocityVariance: 4,
    processNoise: 1,
    degradedSigma95M: 50,
  });
  const updated = updateGnss(start, [8, -2], 1);
  assert.equal(updated.accepted, true);
  assert.ok(updated.filter.x[0]! > 4 && updated.filter.x[0]! < 8);
  assert.ok(updated.filter.P[0]![0]! < start.P[0]![0]!);
  const P = updated.filter.P;
  for (let i = 0; i < P.length; i++) {
    assert.ok(P[i]![i]! > 0);
    for (let j = 0; j < P.length; j++) assert.ok(Math.abs(P[i]![j]! - P[j]![i]!) < 1e-9);
  }
  assert.ok(updated.gain[0]![0]! > 0);
});

test("a heading measurement wraps across ±pi", () => {
  const filter = createVehicleFilter({
    axes: 2,
    heading: true,
    position: [0, 0],
    headingRad: Math.PI - 0.05,
    positionVariance: 1,
    headingVariance: 0.5,
    processNoise: 0.1,
    degradedSigma95M: 40,
    nisGate: 20,
  });
  const updated = updateHeading(filter, -Math.PI + 0.05, 0.01);
  assert.equal(updated.accepted, true);
  const heading = updated.filter.x[4]!;
  assert.ok(Math.abs(wrapAngle(heading - (-Math.PI + 0.05))) < 0.2, `heading ${heading}`);
});

test("airspeed along heading and a rangefinder altitude correct those axes", () => {
  const air = createVehicleFilter({
    axes: 3,
    heading: true,
    position: [0, 0, 10],
    headingRad: 0,
    positionVariance: 4,
    velocityVariance: 4,
    processNoise: 0.2,
    degradedSigma95M: 40,
  });
  const speed = updateAirspeed(air, 3, 1);
  assert.equal(speed.accepted, true);
  assert.ok(speed.filter.x[3]! > 1, `vx ${speed.filter.x[3]}`);
  assert.ok(Math.abs(speed.filter.x[4]!) < 0.5, `vy ${speed.filter.x[4]}`);
  const beforeZ = speed.filter.P[2]![2]!;
  const altitude = updateAltitude(speed.filter, 8, 0.25);
  assert.equal(altitude.accepted, true);
  assert.ok(altitude.filter.x[2]! < 10 && altitude.filter.x[2]! > 8);
  assert.ok(altitude.filter.P[2]![2]! < beforeZ);
  assert.throws(() => updateAltitude(createVehicleFilter({
    axes: 2,
    position: [0, 0],
    positionVariance: 1,
    processNoise: 0.1,
    degradedSigma95M: 10,
  }), 1, 1), /3D/);
});

test("NIS gate rejects an outlier and leaves the velocity unchanged", () => {
  let filter = createVehicleFilter({
    axes: 2,
    position: [0, 0],
    velocity: [2, 0],
    positionVariance: 1,
    velocityVariance: 0.25,
    processNoise: 0.1,
    degradedSigma95M: 30,
  });
  filter = predict(filter, { dt: 0.2, accel: [0, 0] });
  const before = filter.x.slice();
  const wild = updateVelocity(filter, [40, 30], 0.01, "wheel");
  assert.equal(wild.accepted, false);
  assert.ok(wild.nis > wild.gate);
  assert.deepEqual(wild.filter.x, before);
  assert.equal(wild.filter.rejectedUpdates, 1);
  assert.equal(wild.filter.lastGain, null);
});

test("GNSS-denied position error grows much more slowly with velocity updates than with pure integration", () => {
  const dt = 0.1;
  const steps = 200;
  const runs = 24;
  const accelSigma = 0.5;
  const velSigma = 0.15;
  let kfError = 0;
  let openError = 0;
  for (let run = 0; run < runs; run++) {
    const rng = mulberry32(1_000 + run);
    let truthX = 0;
    let truthY = 0;
    const truthVx = 2;
    const truthVy = 0.4;
    let open = { x: 0, y: 0, vx: truthVx, vy: truthVy };
    let filter = createVehicleFilter({
      axes: 2,
      position: [0, 0],
      velocity: [truthVx, truthVy],
      positionVariance: 0.25,
      velocityVariance: 0.25,
      processNoise: accelSigma * accelSigma,
      degradedSigma95M: 80,
    });
    for (let step = 0; step < steps; step++) {
      truthX += truthVx * dt;
      truthY += truthVy * dt;
      const ax = gaussian(rng) * accelSigma;
      const ay = gaussian(rng) * accelSigma;
      open = {
        x: open.x + open.vx * dt + 0.5 * ax * dt * dt,
        y: open.y + open.vy * dt + 0.5 * ay * dt * dt,
        vx: open.vx + ax * dt,
        vy: open.vy + ay * dt,
      };
      filter = predict(filter, { dt, accel: [ax, ay] });
      const measured = updateVelocity(
        filter,
        [truthVx + gaussian(rng) * velSigma, truthVy + gaussian(rng) * velSigma],
        velSigma * velSigma,
        "visual-odometry",
      );
      if (measured.accepted) filter = measured.filter;
    }
    kfError += positionError(filter, truthX, truthY);
    openError += Math.hypot(open.x - truthX, open.y - truthY);
  }
  assert.ok(openError > 5, `open-loop error ${openError} was too small to compare`);
  assert.ok(kfError < openError * 0.5, `kalman ${kfError} vs integration ${openError}`);
});

test("predict-only integration matches the open kinematic step", () => {
  const filter = predict(createVehicleFilter({
    axes: 2,
    position: [1, -2],
    velocity: [3, 0.5],
    positionVariance: 1,
    processNoise: 0.2,
    degradedSigma95M: 20,
  }), { dt: 0.4, accel: [0.5, -0.25] });
  const dt = 0.4;
  const x = 1 + 3 * dt + 0.5 * 0.5 * dt * dt;
  const y = -2 + 0.5 * dt + 0.5 * -0.25 * dt * dt;
  assert.ok(Math.abs(filter.x[0]! - x) < 1e-12);
  assert.ok(Math.abs(filter.x[1]! - y) < 1e-12);
  assert.ok(filter.P[0]![0]! > 1, "position variance grows when position is not measured");
});

test("NIS and NEES stay inside a consistency band when the model matches the simulation", () => {
  const rng = mulberry32(42);
  const dt = 1;
  const steps = 80;
  const r = 1;
  let filter = createVehicleFilter({
    axes: 2,
    position: [0, 0],
    velocity: [1, -0.5],
    positionVariance: 4,
    velocityVariance: 1,
    processNoise: 1e-4,
    degradedSigma95M: 100,
  });
  let truthX = 0;
  let truthY = 0;
  const vx = 1;
  const vy = -0.5;
  let nisSum = 0;
  let neesSum = 0;
  let accepted = 0;
  for (let step = 0; step < steps; step++) {
    truthX += vx * dt;
    truthY += vy * dt;
    filter = predict(filter, { dt, accel: [0, 0] });
    const zx = truthX + gaussian(rng) * Math.sqrt(r);
    const zy = truthY + gaussian(rng) * Math.sqrt(r);
    const updated = updateGnss(filter, [zx, zy], r);
    if (!updated.accepted) continue;
    filter = updated.filter;
    accepted += 1;
    nisSum += updated.nis;
    const ex = filter.x[0]! - truthX;
    const ey = filter.x[1]! - truthY;
    const P = filter.P;
    const det = P[0]![0]! * P[1]![1]! - P[0]![1]! * P[1]![0]!;
    const nees = (ex * (P[1]![1]! * ex - P[0]![1]! * ey) + ey * (-P[1]![0]! * ex + P[0]![0]! * ey)) / det;
    neesSum += nees;
  }
  assert.ok(accepted > 70);
  const meanNis = nisSum / accepted;
  const meanNees = neesSum / accepted;
  assert.ok(meanNis > 0.8 && meanNis < 3.5, `mean NIS ${meanNis}`);
  assert.ok(meanNees > 0.6 && meanNees < 4.5, `mean NEES ${meanNees}`);
  const health = navHealth(filter);
  assert.equal(health.navState, "nominal");
  assert.ok(health.ellipse95.majorM >= health.ellipse1.majorM);
});

test("uncertainty widens clearance and the lost-link hold, and a large 95% error is degraded", () => {
  const margins = navigationMargins(6, { clearanceM: 1.5, holdMarginM: 2 });
  assert.equal(margins.clearanceM, 7.5);
  assert.equal(margins.holdMarginM, 8);
  const loose = createVehicleFilter({
    axes: 2,
    position: [0, 0],
    positionVariance: 100,
    processNoise: 1,
    degradedSigma95M: 10,
  });
  assert.equal(navHealth(loose).degraded, true);
  assert.equal(navHealth(loose).navState, "degraded");
});
