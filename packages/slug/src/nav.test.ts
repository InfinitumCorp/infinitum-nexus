import assert from "node:assert/strict";
import { test } from "node:test";
import { avoidStep, DStarLite, fuseNavigation, getCost, makeCostMap, planAStar, rasterNoGo, setCost } from "./nav.ts";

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

test("GNSS-denied navigation dead-reckons and does not reuse a stale fix", () => {
  const denied = fuseNavigation({ x: 0, y: 0, headingRad: 0 }, { x: 9, y: 9, valid: false }, { distanceM: 2, headingRad: 0 });
  assert.equal(denied.source, "dead-reckoning");
  assert.equal(denied.pose.x, 2);
  assert.equal(denied.pose.y, 0);
  const fixed = fuseNavigation(denied.pose, { x: 4, y: 1, valid: true }, { distanceM: 2, headingRad: Math.PI / 2 });
  assert.equal(fixed.source, "gnss");
  assert.equal(fixed.pose.x, 4);
  assert.equal(fixed.pose.y, 1);
});

test("obstacle avoidance holds or asks for a replan", () => {
  const map = makeCostMap(4, 1);
  const path = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }];
  assert.deepEqual(avoidStep(path, 0, map, true), { index: 0, action: "hold" });
  setCost(map, 1, 0, Infinity);
  assert.equal(avoidStep(path, 0, map, false).action, "replan");
});
