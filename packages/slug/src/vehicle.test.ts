import assert from "node:assert/strict";
import { test } from "node:test";
import { casevacMission, reconMission, resupplyMission } from "./missions.ts";
import { hashRoute, SlugVehicle } from "./vehicle.ts";

const FENCE = [{ x: -30, y: -30 }, { x: 30, y: -30 }, { x: 30, y: 30 }, { x: -30, y: 30 }];

function vehicle(): SlugVehicle {
  return new SlugVehicle("SLUG-001", { watchdogMs: 60_000 });
}

test("mission start and route changes wait for approval", () => {
  const slug = vehicle();
  const mission = resupplyMission({
    id: "r1",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "ammo-crate", qty: 1, massKg: 5 }],
    drops: [{ id: "d1", x: 10, y: 0 }],
  });
  slug.loadMission(mission);
  slug.tick({ dtS: 1, nowMs: 1_000, linkSilentS: 0, battery: 0.9 });
  assert.equal(slug.state, "mission-loaded");
  assert.equal(slug.position.x, 0);
  slug.approve("op-a", "mission-start");
  assert.equal(slug.state, "en-route");
  slug.proposeRoute([{ x: 4, y: 4 }]);
  assert.equal(slug.state, "holding");
  const held = slug.position.x;
  slug.tick({ dtS: 1, nowMs: 2_000, linkSilentS: 0, battery: 0.9 });
  assert.equal(slug.position.x, held);
  slug.approve("op-b", "route-change");
  assert.equal(slug.state, "en-route");
  assert.equal(hashRoute(slug.mission!.waypoints), hashRoute([{ x: 4, y: 4 }]));
  const blocked = vehicle();
  assert.throws(() => blocked.loadMission(resupplyMission({
    id: "bad",
    home: { x: 0, y: 0 },
    fence: FENCE,
    noGo: [[{ x: 2, y: -2 }, { x: 8, y: -2 }, { x: 8, y: 2 }, { x: 2, y: 2 }]],
    manifest: [{ sku: "water", qty: 1, massKg: 1 }],
    drops: [{ id: "d1", x: 10, y: 0 }],
  })), /no-go/);
});

test("e-stop latches, personnel slow the vehicle, and the watchdog faults it", () => {
  const slug = vehicle();
  slug.loadMission(resupplyMission({
    id: "r2",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 1, massKg: 1 }],
    drops: [{ id: "d1", x: 20, y: 0 }],
  }));
  slug.approve("op-a", "mission-start");
  slug.setPersonnel([{ x: 1, y: 0 }]);
  slug.tick({ dtS: 1, nowMs: 1_000, linkSilentS: 0, battery: 0.9 });
  assert.ok(slug.speedMs <= 0.5);
  assert.ok(slug.position.x <= 0.51);
  slug.estop("op-a");
  const stopped = slug.position.x;
  slug.tick({ dtS: 1, nowMs: 2_000, linkSilentS: 0, battery: 0.9 });
  assert.equal(slug.state, "e-stop");
  assert.equal(slug.position.x, stopped);
  slug.clearEstop("op-a");
  assert.equal(slug.state, "idle");
  const tired = new SlugVehicle("SLUG-002", { watchdogMs: 1_000 });
  tired.loadMission(resupplyMission({
    id: "r3",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 1, massKg: 1 }],
    drops: [{ id: "d1", x: 5, y: 0 }],
  }));
  tired.approve("op-a", "mission-start");
  tired.tick({ dtS: 1, nowMs: 0, linkSilentS: 0, battery: 0.9 });
  tired.tick({ dtS: 1, nowMs: 5_000, linkSilentS: 0, battery: 0.9 });
  assert.equal(tired.state, "fault");
  tired.acknowledgeFault("op-a");
  assert.equal(tired.state, "idle");
});

test("dead battery holds and a fence breach returns toward home", () => {
  const slug = vehicle();
  slug.loadMission(resupplyMission({
    id: "r4",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 1, massKg: 1 }],
    drops: [{ id: "d1", x: 10, y: 0 }],
  }));
  slug.approve("op-a", "mission-start");
  slug.tick({ dtS: 1, nowMs: 1_000, linkSilentS: 0, battery: 0.9 });
  assert.ok(slug.position.x > 1);
  slug.tick({ dtS: 1, nowMs: 2_000, linkSilentS: 0, battery: 0 });
  assert.equal(slug.state, "holding");
  const drifted = vehicle();
  drifted.loadMission(resupplyMission({
    id: "r5",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 1, massKg: 1 }],
    drops: [{ id: "d1", x: 10, y: 0 }],
  }));
  drifted.approve("op-a", "mission-start");
  drifted.tick({ dtS: 1, nowMs: 1_000, linkSilentS: 0, battery: 0.9, drift: { x: 40, y: 0 } });
  assert.equal(drifted.state, "returning");
  const outside = drifted.position.x;
  drifted.tick({ dtS: 1, nowMs: 2_000, linkSilentS: 0, battery: 0.9 });
  assert.ok(drifted.position.x < outside);
});

test("recon logs an observation and does not accept an engagement field", () => {
  const slug = vehicle();
  slug.loadMission(reconMission({ id: "obs", home: { x: 0, y: 0 }, fence: FENCE, waypoints: [{ x: 1, y: 0 }] }));
  slug.approve("op-a", "mission-start");
  slug.logObservation("ford looks passable", "2026-12-13T00:00:00Z");
  assert.equal(slug.mission?.recon?.observations[0]?.note, "ford looks passable");
  const casevac = casevacMission({
    id: "c",
    home: { x: 0, y: 0 },
    fence: FENCE,
    litterId: "litter-1",
    priority: "priority",
    pickup: { x: 0, y: 0 },
    handoff: { x: 2, y: 0 },
  });
  slug.estop("op-a");
  slug.clearEstop("op-a");
  slug.loadMission(casevac);
  slug.approve("op-a", "mission-start");
  slug.tick({ dtS: 1, nowMs: 10_000, linkSilentS: 0, battery: 0.9 });
  assert.equal(slug.state, "loading");
  slug.finishCargo();
  slug.tick({ dtS: 1, nowMs: 11_000, linkSilentS: 0, battery: 0.9 });
  slug.tick({ dtS: 1, nowMs: 12_000, linkSilentS: 0, battery: 0.9 });
  assert.equal(slug.state, "unloading");
  assert.throws(() => slug.finishCargo(), /two distinct/);
  assert.throws(() => slug.releaseHandoff("medic", "medic"), /two distinct/);
  slug.releaseHandoff("medic-1", "medic-2");
  slug.finishCargo();
  assert.equal(slug.state, "returning");
  assert.ok(slug.audit.entries().some((entry) => entry.reason.includes("CASEVAC")));
});

test("degraded navigation holds, and a lost link widens its standoff", () => {
  const degraded = new SlugVehicle("SLUG-009", { degradedSigma95M: 0.5, watchdogMs: 60_000 });
  degraded.loadMission(resupplyMission({
    id: "wide",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 1, massKg: 1 }],
    drops: [{ id: "d1", x: 10, y: 0 }],
  }));
  degraded.approve("op-a", "mission-start");
  assert.equal(degraded.navState, "degraded");
  degraded.tick({ dtS: 1, nowMs: 1_000, linkSilentS: 0, battery: 0.9 });
  assert.equal(degraded.state, "holding");
  assert.ok(degraded.audit.entries().some((entry) => entry.reason === "degraded navigation"));

  const quiet = new SlugVehicle("SLUG-010", { lostLinkHoldMarginM: 4, holdAfterS: 2, returnAfterS: 30, watchdogMs: 60_000 });
  quiet.loadMission(resupplyMission({
    id: "quiet",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 1, massKg: 1 }],
    drops: [{ id: "d1", x: 10, y: 0 }],
  }));
  quiet.approve("op-a", "mission-start");
  quiet.tick({ dtS: 1, nowMs: 1_000, linkSilentS: 3, battery: 0.9 });
  assert.equal(quiet.state, "holding");
  assert.ok(quiet.holdMarginM > 4);
});
