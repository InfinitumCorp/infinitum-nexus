/**
 * Ground traversability on the shared occupancy octree.
 * LiDAR frames, sonar filtering and slope all come from `@infinitum/drone-backend`.
 * This module only adds step height, negative obstacles and a ground cost.
 */
import {
  OccupancyMap,
  avoidanceHook,
  decodeLidar,
  registerScan,
  slopeDegrees,
  SonarFilter,
  type AvoidanceAdvisory,
  type LidarFrame,
  type SonarFrame,
} from "@infinitum/drone-backend";

export interface GroundLimits {
  maxSlopeDeg: number;
  maxStepM: number;
  maxDropM: number;
}

export interface Column {
  ix: number;
  iy: number;
  z: number;
}

export interface GroundClass {
  traversable: boolean;
  slopeDeg: number | null;
  stepM: number;
  negative: boolean;
  reason: "clear" | "step" | "slope" | "negative" | "unobserved";
}

export function columnHeights(map: OccupancyMap): Map<string, Column> {
  const columns = new Map<string, Column>();
  for (const cell of map.occupied()) {
    const key = `${cell.ix},${cell.iy}`;
    const previous = columns.get(key);
    if (!previous || cell.center.z > previous.z) columns.set(key, { ix: cell.ix, iy: cell.iy, z: cell.center.z });
  }
  return columns;
}

function neighbor(columns: Map<string, Column>, ix: number, iy: number, dx: number, dy: number): Column | undefined {
  return columns.get(`${ix + dx},${iy + dy}`);
}

/** Slope, step and negative-obstacle class for one ground column. */
export function classifyGround(columns: Map<string, Column>, ix: number, iy: number, cellM: number, limits: GroundLimits): GroundClass {
  if (!(cellM > 0)) throw new Error("invalid cell size");
  const self = columns.get(`${ix},${iy}`);
  const orthogonal: Array<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (!self) {
    const around = orthogonal.map(([dx, dy]) => neighbor(columns, ix, iy, dx, dy)).filter((item) => item !== undefined);
    if (around.length >= 2) return { traversable: false, slopeDeg: null, stepM: 0, negative: true, reason: "negative" };
    return { traversable: false, slopeDeg: null, stepM: 0, negative: false, reason: "unobserved" };
  }
  let stepM = 0;
  let dropM = 0;
  for (const [dx, dy] of orthogonal) {
    const next = neighbor(columns, ix, iy, dx, dy);
    if (!next) continue;
    stepM = Math.max(stepM, next.z - self.z);
    dropM = Math.max(dropM, self.z - next.z);
  }
  const west = neighbor(columns, ix, iy, -1, 0);
  const east = neighbor(columns, ix, iy, 1, 0);
  const north = neighbor(columns, ix, iy, 0, 1);
  const south = neighbor(columns, ix, iy, 0, -1);
  const slopeDeg = west && east && north && south ? slopeDegrees(west.z, east.z, north.z, south.z, cellM) : null;
  if (dropM > limits.maxDropM) return { traversable: false, slopeDeg, stepM, negative: true, reason: "negative" };
  if (stepM > limits.maxStepM) return { traversable: false, slopeDeg, stepM, negative: false, reason: "step" };
  if (slopeDeg !== null && slopeDeg > limits.maxSlopeDeg) return { traversable: false, slopeDeg, stepM, negative: false, reason: "slope" };
  return { traversable: true, slopeDeg, stepM, negative: false, reason: "clear" };
}

/** Infinite cost for a hard hazard. Unobserved ground is expensive, not blocked. */
export function traversabilityCost(cls: GroundClass): number {
  if (cls.reason === "negative" || cls.reason === "step" || cls.reason === "slope") return Infinity;
  if (!cls.traversable) return 5;
  return 1 + (cls.slopeDeg ?? 0) / 45;
}

/** Insert one decoded LiDAR frame. Points are sensor-frame metres; yaw rotates them into the map. */
export function integrateLidar(map: OccupancyMap, frame: LidarFrame, vehicle: string): number {
  const origin = { ...frame.pose.position };
  if (!map.index(origin)) throw new Error("LiDAR origin is outside the occupancy volume");
  const yaw = frame.pose.yaw;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  let inserted = 0;
  for (const point of frame.points) {
    const world = {
      x: origin.x + cos * point.position.x - sin * point.position.y,
      y: origin.y + sin * point.position.x + cos * point.position.y,
      z: origin.z + point.position.z,
    };
    if (!map.index(world)) continue;
    map.insertRay(origin, world, true, vehicle);
    inserted += 1;
  }
  return inserted;
}

export function decodeAndIntegrate(map: OccupancyMap, raw: unknown, vehicle: string): number {
  return integrateLidar(map, decodeLidar(raw), vehicle);
}

/** GNSS-denied scan match. The shared ICP registerer supplies the pose correction. */
export function correctWithIcp(
  previous: { x: number; y: number; z: number }[] | null,
  source: { x: number; y: number; z: number }[],
  prior: { position: { x: number; y: number; z: number }; yaw: number; pitch: number; roll: number },
) {
  return registerScan(previous, source, prior);
}

/** Near-field sonar. A hold recommendation is advice; it does not move the vehicle. */
export function groundAvoidance(vehicle: string, frame: SonarFrame, filter = new SonarFilter()): AvoidanceAdvisory {
  return avoidanceHook(vehicle, "close-quarters", filter.apply(frame));
}
