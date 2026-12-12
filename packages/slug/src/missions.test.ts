import assert from "node:assert/strict";
import { test } from "node:test";
import { casevacMission, cargoSummary, reconMission, relayMission, resupplyMission } from "./missions.ts";

const FENCE = [{ x: -30, y: -30 }, { x: 30, y: -30 }, { x: 30, y: 30 }, { x: -30, y: 30 }];

test("mission builders keep an approval gate and reject bad payloads", () => {
  const resupply = resupplyMission({
    id: "r1",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 2, massKg: 3 }],
    drops: [{ id: "d1", x: 5, y: 0 }],
  });
  assert.equal(resupply.needsApproval, true);
  assert.equal(resupply.kind, "resupply");
  assert.equal(cargoSummary(resupply), "1 lines, 6 kg, drops 1");
  assert.throws(() => resupplyMission({ id: "r1", home: { x: 0, y: 0 }, fence: FENCE, manifest: [], drops: [{ id: "d1", x: 1, y: 0 }] }), /empty/);
  const casevac = casevacMission({
    id: "c1",
    home: { x: 0, y: 0 },
    fence: FENCE,
    litterId: "litter-9",
    priority: "urgent",
    pickup: { x: 1, y: 0 },
    handoff: { x: 2, y: 0 },
  });
  assert.equal(casevac.casevac?.released, false);
  assert.equal(reconMission({ id: "o1", home: { x: 0, y: 0 }, fence: FENCE, waypoints: [{ x: 3, y: 0 }] }).recon?.observations.length, 0);
  assert.equal(relayMission({ id: "n1", home: { x: 0, y: 0 }, fence: FENCE, station: { x: 4, y: 0 }, minQuality: 0.4 }).relay?.minQuality, 0.4);
  assert.throws(() => relayMission({ id: "n1", home: { x: 0, y: 0 }, fence: FENCE, station: { x: 0, y: 0 }, minQuality: 2 }), /quality/);
});
