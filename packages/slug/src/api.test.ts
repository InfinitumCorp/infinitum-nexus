import assert from "node:assert/strict";
import { test } from "node:test";
import { Fleet, slugFleetApi, type FleetRole } from "./api.ts";

const tokens = new Map<string, FleetRole>([
  ["agent-test", "agent"],
  ["operator-test", "operator"],
]);

function api() {
  return { fleet: new Fleet(), handle: slugFleetApi(new Fleet(), tokens) };
}

test("agent keys are read-only and operator keys can register", async () => {
  const fleet = new Fleet();
  const handle = slugFleetApi(fleet, tokens);
  const denied = await handle(new Request("https://slug.test/api/slug/vehicles", {
    method: "POST",
    headers: { authorization: "Bearer agent-test", "content-type": "application/json" },
    body: JSON.stringify({ serial: 1 }),
  }));
  assert.equal(denied.status, 403);
  const missing = await handle(new Request("https://slug.test/api/slug/vehicles"));
  assert.equal(missing.status, 401);
  const created = await handle(new Request("https://slug.test/api/slug/vehicles", {
    method: "POST",
    headers: { authorization: "Bearer operator-test", "content-type": "application/json" },
    body: JSON.stringify({ serial: 4 }),
  }));
  assert.equal(created.status, 201);
  assert.equal((await created.json()).callsign, "SLUG-004");
  const listed = await handle(new Request("https://slug.test/api/slug/vehicles", {
    headers: { authorization: "Bearer agent-test" },
  }));
  const body = await listed.json();
  assert.equal(body.vehicles[0].callsign, "SLUG-004");
  assert.equal(body.vehicles[0].engagement, "none");
  const weapon = await handle(new Request("https://slug.test/api/slug/vehicles/SLUG-004/mission", {
    method: "POST",
    headers: { authorization: "Bearer operator-test", "content-type": "application/json" },
    body: JSON.stringify({ weapon: "none" }),
  }));
  assert.equal(weapon.status, 400);
  const loaded = await handle(new Request("https://slug.test/api/slug/vehicles/SLUG-004/mission", {
    method: "POST",
    headers: { authorization: "Bearer operator-test", "content-type": "application/json" },
    body: JSON.stringify({
      id: "r1",
      kind: "resupply",
      home: { x: 0, y: 0 },
      fence: [{ x: -20, y: -20 }, { x: 20, y: -20 }, { x: 20, y: 20 }, { x: -20, y: 20 }],
      manifest: [{ sku: "water", qty: 1, massKg: 1 }],
      drops: [{ id: "d1", x: 5, y: 0 }],
    }),
  }));
  assert.equal(loaded.status, 200);
  assert.equal((await loaded.json()).state, "mission-loaded");
  const agentApprove = await handle(new Request("https://slug.test/api/slug/vehicles/SLUG-004/approve", {
    method: "POST",
    headers: { authorization: "Bearer agent-test", "content-type": "application/json" },
    body: JSON.stringify({ operatorId: "op-a", action: "mission-start" }),
  }));
  assert.equal(agentApprove.status, 403);
});

test("duplicate serials conflict", async () => {
  const { handle } = api();
  const send = () => handle(new Request("https://slug.test/api/slug/vehicles", {
    method: "POST",
    headers: { authorization: "Bearer operator-test", "content-type": "application/json" },
    body: JSON.stringify({ serial: 1 }),
  }));
  assert.equal((await send()).status, 201);
  assert.equal((await send()).status, 409);
});
