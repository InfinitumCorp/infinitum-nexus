/**
 * SLUG mission payloads. Logistics, CASEVAC, reconnaissance and relay.
 * Every mission still needs a person's approval before the vehicle moves.
 * There is no engagement, target or weapon field.
 */
import type { Point, Polygon } from "@infinitum/autonomy/geo.ts";

export type MissionKind = "resupply" | "casevac" | "recon" | "relay";
export type CasevacPriority = "urgent" | "priority" | "routine";

export interface CargoItem {
  sku: string;
  qty: number;
  massKg: number;
}

export interface DropPoint {
  id: string;
  x: number;
  y: number;
}

export interface ReconObservation {
  at: string;
  note: string;
  x: number;
  y: number;
}

export interface GroundMission {
  id: string;
  kind: MissionKind;
  home: Point;
  waypoints: Point[];
  fence: Polygon;
  noGo?: Polygon[];
  needsApproval: true;
  resupply?: { manifest: CargoItem[]; drops: DropPoint[] };
  casevac?: {
    litterId: string;
    priority: CasevacPriority;
    pickup: Point;
    handoff: Point;
    released: boolean;
  };
  recon?: { observations: ReconObservation[] };
  relay?: { minQuality: number };
}

const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const PRIORITIES: readonly CasevacPriority[] = ["urgent", "priority", "routine"];

function point(value: Point, name: string): Point {
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || Math.abs(value.x) > 100_000 || Math.abs(value.y) > 100_000) {
    throw new Error(`invalid ${name}`);
  }
  return { x: value.x, y: value.y };
}

function fenceOf(fence: Polygon): Polygon {
  if (fence.length < 3) throw new Error("fence needs at least 3 points");
  return fence.map((corner, index) => point(corner, `fence[${index}]`));
}

function identity(id: string): string {
  if (!ID.test(id)) throw new Error("invalid mission id");
  return id;
}

export function resupplyMission(input: {
  id: string;
  home: Point;
  fence: Polygon;
  noGo?: Polygon[];
  manifest: CargoItem[];
  drops: DropPoint[];
}): GroundMission {
  if (!input.manifest.length) throw new Error("resupply manifest is empty");
  if (!input.drops.length) throw new Error("resupply has no drop point");
  const manifest = input.manifest.map((item) => {
    if (!ID.test(item.sku) || !(item.qty > 0) || !(item.massKg > 0)) throw new Error("invalid cargo line");
    return { sku: item.sku, qty: item.qty, massKg: item.massKg };
  });
  const drops = input.drops.map((drop) => {
    if (!ID.test(drop.id)) throw new Error("invalid drop id");
    const at = point(drop, "drop");
    return { id: drop.id, x: at.x, y: at.y };
  });
  return {
    id: identity(input.id),
    kind: "resupply",
    home: point(input.home, "home"),
    waypoints: drops.map((drop) => ({ x: drop.x, y: drop.y })),
    fence: fenceOf(input.fence),
    noGo: input.noGo,
    needsApproval: true,
    resupply: { manifest, drops },
  };
}

export function casevacMission(input: {
  id: string;
  home: Point;
  fence: Polygon;
  noGo?: Polygon[];
  litterId: string;
  priority: CasevacPriority;
  pickup: Point;
  handoff: Point;
}): GroundMission {
  if (!ID.test(input.litterId)) throw new Error("invalid litter id");
  if (!PRIORITIES.includes(input.priority)) throw new Error("invalid CASEVAC priority");
  const pickup = point(input.pickup, "pickup");
  const handoff = point(input.handoff, "handoff");
  return {
    id: identity(input.id),
    kind: "casevac",
    home: point(input.home, "home"),
    waypoints: [pickup, handoff],
    fence: fenceOf(input.fence),
    noGo: input.noGo,
    needsApproval: true,
    casevac: { litterId: input.litterId, priority: input.priority, pickup, handoff, released: false },
  };
}

export function reconMission(input: {
  id: string;
  home: Point;
  fence: Polygon;
  noGo?: Polygon[];
  waypoints: Point[];
}): GroundMission {
  if (!input.waypoints.length) throw new Error("recon route is empty");
  return {
    id: identity(input.id),
    kind: "recon",
    home: point(input.home, "home"),
    waypoints: input.waypoints.map((waypoint, index) => point(waypoint, `waypoint[${index}]`)),
    fence: fenceOf(input.fence),
    noGo: input.noGo,
    needsApproval: true,
    recon: { observations: [] },
  };
}

export function relayMission(input: {
  id: string;
  home: Point;
  fence: Polygon;
  noGo?: Polygon[];
  station: Point;
  minQuality: number;
}): GroundMission {
  if (!(input.minQuality >= 0 && input.minQuality <= 1)) throw new Error("relay quality must be 0–1");
  const station = point(input.station, "station");
  return {
    id: identity(input.id),
    kind: "relay",
    home: point(input.home, "home"),
    waypoints: [station],
    fence: fenceOf(input.fence),
    noGo: input.noGo,
    needsApproval: true,
    relay: { minQuality: input.minQuality },
  };
}

export function cargoSummary(mission: GroundMission): string {
  if (mission.kind !== "resupply" || !mission.resupply) return "none";
  const mass = mission.resupply.manifest.reduce((sum, item) => sum + item.qty * item.massKg, 0);
  return `${mission.resupply.manifest.length} lines, ${mass} kg, drops ${mission.resupply.drops.length}`;
}
