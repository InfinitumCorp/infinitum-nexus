import assert from "node:assert/strict";
import { test } from "node:test";
import { avoidStep, blockedWithClearance, deadReckonPose, DStarLite, fuseNavigation, getCost, makeCostMap, planAStar, rasterNoGo, setCost } from "./nav.ts";

test("A* goes around a wall and stays out of no-go cells", () => {
  const map = makeCostMap(12, 5, 1, 0, 0);
  for (let y = 0; y < 4; y++) setCost(map, 5, y, Infinity);
  rasterNoGo(map, [[{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.2 }, { x: 0.8, y: 0.8 }, { x: 0.2, y: 0.8 }]]);
  const path = planAStar(map, { x: 0, y: 2 }, { x: 11, y: 2 });
  assert.ok(path);
  assert.equal(path[0]!.x, 0);
  assert.equal(path.at(-1)!.x, 11);
  assert.ok(path.every((cell) => Number.isFinite(getCost(map, cell.x, cell.y))));
  assert.ok(path.some((cell) => cell.y === 4));
  assert.equal(planAStar(map, { x: 5, y: 0 }, { x: 11, y: 2 }), null);
});

test("D*-Lite repairs the route when the corridor is blocked", () => {
  const map = makeCostMap(5, 3);
  setCost(map, 2, 1, Infinity);
  const planner = new DStarLite(map, { x: 0, y: 1 }, { x: 4, y: 1 });
  const first = planner.path();
  assert.ok(first);
  assert.ok(first.every((cell) => !(cell.x === 2 && cell.y === 1)));
  assert.ok(first.some((cell) => cell.y !== 1));
  assert.equal(planner.block([{ x: 2, y: 0 }, { x: 2, y: 2 }]), null);
});

test("GNSS-denied navigation filters odometry and does not reuse a stale fix", () => {
  const odom = { distanceM: 2, headingRad: 0 };
  const denied = fuseNavigation({ x: 0, y: 0, headingRad: 0 }, { x: 9, y: 9, valid: false }, odom);
  assert.equal(denied.source, "gnss-denied");
  assert.equal(denied.pose.x, deadReckonPose({ x: 0, y: 0, headingRad: 0 }, odom).x);
  assert.equal(denied.pose.y, 0);
  assert.notEqual(denied.pose.x, 9);
  assert.ok(denied.sigma95M > 0);
  assert.equal(denied.navState, "nominal");
  const fixed = fuseNavigation(denied.pose, { x: 4, y: 1, valid: true, variance: 0.05 }, { distanceM: 2, headingRad: Math.PI / 2 }, { filter: denied.filter });
  assert.equal(fixed.source, "gnss");
  assert.ok(Math.abs(fixed.pose.x - 4) < 0.35, `x ${fixed.pose.x}`);
  assert.ok(Math.abs(fixed.pose.y - 1) < 0.35, `y ${fixed.pose.y}`);
  assert.notEqual(fixed.pose.x, 9);
});

test("velocity updates keep GNSS-denied error below open-loop integration", () => {
  const noise = [0.4, -0.3, 0.5, -0.2, 0.35, -0.45, 0.25, -0.15, 0.4, -0.35, 0.3, -0.25];
  let truth = 0;
  let open = 0;
  let pose = { x: 0, y: 0, headingRad: 0 };
  let filter = undefined as ReturnType<typeof fuseNavigation>["filter"] | undefined;
  for (const n of noise) {
    truth += 1;
    const step = 1 + n;
    open += step;
    const fused = fuseNavigation(pose, { x: 0, y: 0, valid: false }, { distanceM: Math.max(0, step), headingRad: 0 }, {
      filter,
      dtS: 1,
      velocity: { vx: 1 + n * 0.05, vy: 0, variance: 0.01, source: "wheel" },
    });
    pose = fused.pose;
    filter = fused.filter;
  }
  const openError = Math.abs(open - truth);
  const filterError = Math.abs(pose.x - truth);
  assert.ok(openError > 0.4, `open-loop error ${openError}`);
  assert.ok(filterError < openError * 0.5, `filter ${filterError} vs integration ${openError}`);
});

test("planner clearance widens with position uncertainty and D*-Lite uses the same halo", () => {
  const map = makeCostMap(7, 5);
  for (let y = 0; y < 4; y++) setCost(map, 3, y, Infinity);
  const through = planAStar(map, { x: 0, y: 2 }, { x: 6, y: 2 }, 0);
  assert.ok(through);
  assert.ok(through.some((cell) => cell.y === 4));
  assert.equal(planAStar(map, { x: 0, y: 2 }, { x: 6, y: 2 }, 1), null);
  assert.equal(blockedWithClearance(map, 3, 4, 1), true);
  assert.equal(blockedWithClearance(map, 3, 4, 0), false);
  const widened = new DStarLite(map, { x: 0, y: 2 }, { x: 6, y: 2 }, 1);
  assert.equal(widened.path(), null);
  const open = new DStarLite(map, { x: 0, y: 2 }, { x: 6, y: 2 }, 0);
  assert.ok(open.path());
});

test("obstacle avoidance holds or asks for a replan", () => {
  const map = makeCostMap(4, 1);
  const path = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
  assert.deepEqual(avoidStep(path, 0, map, true), { index: 0, action: "hold" });
  setCost(map, 1, 0, Infinity);
  assert.equal(avoidStep(path, 0, map, false).action, "replan");
});
