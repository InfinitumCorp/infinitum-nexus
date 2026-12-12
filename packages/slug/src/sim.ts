/**
 * Scripted missions against an in-process ODIN feed.
 * No radio, vehicle or network is contacted.
 */
import { avoidanceHook, decodeSonar, OccupancyMap } from "@infinitum/drone-backend";
import { Fleet } from "./api.ts";
import { decodeAndIntegrate } from "./perception.ts";
import { casevacMission, relayMission, resupplyMission } from "./missions.ts";
import { makeCostMap, planAStar, setCost } from "./nav.ts";
import { publishSlug, type CommandCoreReport } from "./odin.ts";
import type { SlugVehicle } from "./vehicle.ts";
import type { Polygon } from "@infinitum/autonomy/geo.ts";

const FENCE: Polygon = [
  { x: -40, y: -40 },
  { x: 40, y: -40 },
  { x: 40, y: 40 },
  { x: -40, y: 40 },
];

const DATUM = { originLat: 38.5, originLon: -77.6, originAltM: 100 };

function phase(vehicle: SlugVehicle): string {
  return vehicle.state;
}

function drive(vehicle: SlugVehicle, steps: number, linkSilentS = 0): void {
  let now = 1_000;
  for (let i = 0; i < steps; i++) {
    now += 1_000;
    const before = vehicle.state;
    vehicle.tick({ dtS: 1, nowMs: now, linkSilentS, battery: 0.9 });
    if (vehicle.state === "loading" || vehicle.state === "unloading" || vehicle.state === "idle" || vehicle.state === "fault" || vehicle.state === "e-stop") break;
    if (before === "holding" && vehicle.state === "holding") break;
  }
}

export function simulateResupply(): { state: string; reports: CommandCoreReport[]; mcap: Uint8Array; pathAvoidsWall: boolean; occupied: number } {
  const fleet = new Fleet();
  const vehicle = fleet.register(1);
  const grid = makeCostMap(12, 5);
  for (let y = 0; y < 4; y++) setCost(grid, 5, y, Infinity);
  const path = planAStar(grid, { x: 0, y: 2 }, { x: 11, y: 2 });
  if (!path || path.some((cell) => cell.x === 5 && cell.y < 4)) throw new Error("resupply route entered the wall");
  vehicle.loadMission(resupplyMission({
    id: "resupply-1",
    home: { x: 0, y: 0 },
    fence: FENCE,
    manifest: [{ sku: "water", qty: 2, massKg: 4 }],
    drops: [{ id: "drop-1", x: 8, y: 0 }],
  }));
  if (vehicle.state !== "mission-loaded") throw new Error("mission started without approval");
  vehicle.tick({ dtS: 1, nowMs: 1_000, linkSilentS: 0, battery: 0.9 });
  if (vehicle.state !== "mission-loaded") throw new Error("unapproved tick moved the mission");
  vehicle.approve("op-a", "mission-start");
  drive(vehicle, 20);
  if (phase(vehicle) !== "unloading") throw new Error(`expected unloading, got ${vehicle.state}`);
  const map = new OccupancyMap(0.5, 6);
  const occupied = decodeAndIntegrate(map, {
    model: "generic",
    sensorId: "lidar-1",
    timestampMs: 5_000,
    pose: { x: 0, y: 0, z: 1, yaw: 0, pitch: 0, roll: 0 },
    datum: DATUM,
    points: [[3, 0, -1]],
  }, vehicle.callsign);
  const sonar = decodeSonar({
    kind: "ultrasonic",
    sensorId: "sonar-1",
    timestampMs: 5_000,
    pose: { x: vehicle.position.x, y: vehicle.position.y, z: 0.4, yaw: 0, pitch: 0, roll: 0 },
    datum: null,
    beams: [{ id: "fwd", azimuthDeg: 0, elevationDeg: 0, rangeM: 0.5, maxRangeM: 5 }],
  });
  const advisory = avoidanceHook(vehicle.callsign, "close-quarters", sonar);
  const published = publishSlug({
    callsign: vehicle.callsign,
    x: vehicle.position.x,
    y: vehicle.position.y,
    yaw: 0,
    datum: DATUM,
    map,
    advisory,
    nowIso: "2026-12-13T00:00:00.000Z",
    timestampMs: 5_000,
    mission: vehicle.mission,
    state: vehicle.state,
    linkQuality: 0.9,
  });
  vehicle.finishCargo();
  drive(vehicle, 20);
  return { state: vehicle.state, reports: published.reports, mcap: published.mcap, pathAvoidsWall: true, occupied };
}

export function simulateCasevac(): { released: boolean; state: string; reports: CommandCoreReport[] } {
  const vehicle = new Fleet().register(2);
  vehicle.loadMission(casevacMission({
    id: "casevac-1",
    home: { x: 0, y: 0 },
    fence: FENCE,
    litterId: "litter-1",
    priority: "urgent",
    pickup: { x: 4, y: 0 },
    handoff: { x: 4, y: 6 },
  }));
  vehicle.approve("op-a", "mission-start");
  drive(vehicle, 20);
  if (phase(vehicle) !== "loading") throw new Error(`expected pickup loading, got ${vehicle.state}`);
  vehicle.finishCargo();
  drive(vehicle, 20);
  if (phase(vehicle) !== "unloading") throw new Error(`expected handoff unloading, got ${vehicle.state}`);
  let single = false;
  try {
    vehicle.releaseHandoff("medic-1", "medic-1");
  } catch {
    single = true;
  }
  if (!single) throw new Error("one operator released a CASEVAC handoff");
  vehicle.releaseHandoff("medic-1", "medic-2");
  const published = publishSlug({
    callsign: vehicle.callsign,
    x: vehicle.position.x,
    y: vehicle.position.y,
    yaw: 0,
    datum: DATUM,
    map: new OccupancyMap(0.5, 6),
    advisory: null,
    nowIso: "2026-12-13T00:10:00.000Z",
    timestampMs: 6_000,
    mission: vehicle.mission,
    state: vehicle.state,
    linkQuality: 0.8,
  });
  vehicle.finishCargo();
  drive(vehicle, 30);
  return { released: true, state: vehicle.state, reports: published.reports };
}

export function simulateRelay(): { held: boolean; returned: boolean; stationKept: boolean; reports: CommandCoreReport[] } {
  const vehicle = new Fleet().register(3);
  vehicle.loadMission(relayMission({
    id: "relay-1",
    home: { x: 0, y: 0 },
    fence: FENCE,
    station: { x: 0, y: 0 },
    minQuality: 0.6,
  }));
  vehicle.approve("op-a", "mission-start");
  drive(vehicle, 5);
  if (vehicle.state !== "holding") throw new Error(`expected relay hold, got ${vehicle.state}`);
  for (let i = 0; i < 8; i++) vehicle.stationKeep([{ x: 20, y: 0, quality: 0.2 }], 0);
  const moved = vehicle.position.x > 5;
  let refused = false;
  try {
    vehicle.stationKeep([{ x: 20, y: 0, quality: 0.1 }], 20);
  } catch {
    refused = true;
  }
  let now = 5_000;
  const step = (linkSilentS: number) => {
    now += 1_000;
    vehicle.tick({ dtS: 1, nowMs: now, linkSilentS, battery: 0.9 });
  };
  step(6);
  const held = vehicle.state === "holding";
  step(20);
  const returning = phase(vehicle) === "returning";
  const before = vehicle.position.x;
  step(21);
  const published = publishSlug({
    callsign: vehicle.callsign,
    x: vehicle.position.x,
    y: vehicle.position.y,
    yaw: 0,
    datum: DATUM,
    map: new OccupancyMap(0.5, 6),
    advisory: null,
    nowIso: "2026-12-13T00:20:00.000Z",
    timestampMs: 22_000,
    mission: vehicle.mission,
    state: vehicle.state,
    linkQuality: 0.1,
  });
  return {
    held: held && refused,
    returned: returning && vehicle.position.x < before && moved,
    stationKept: moved,
    reports: published.reports,
  };
}
