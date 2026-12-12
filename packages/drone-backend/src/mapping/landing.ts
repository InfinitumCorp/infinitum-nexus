/**
 * Landing-slope advisory.
 *
 * Apache-2.0. Slope uses the Zevenbergen-Thorne centered difference as
 * implemented by NASA Ames Stereo Pipeline
 * `src/asp/PcAlign/SlopeAspect.cc` at commit
 * f028d112ae32cc4643f568c136fd4e779d1f54f5, which follows GDAL's gdaldem
 * (MIT) approximation:
 *   dx = (zWest - zEast) / cell, dy = (zSouth - zNorth) / cell,
 *   slope = atan(hypot(dx, dy) / 2).
 * The result is an advisory. It does not command a landing and does not
 * grant operator approval.
 */
import type { OccupancyMap } from "./octree.ts";
import type { Pose, Vec3 } from "./math.ts";

export interface LandingAdvisory {
  controlAuthority: false;
  engagement: "none";
  needsApproval: true;
  operatorApprovalRequired: true;
  advisoryOnly: true;
  recommendation: "candidate" | "no-site";
  slopeDeg: number | null;
  position: Vec3 | null;
  reason: string;
}

/** Degrees. `cellM` is the ground distance between adjacent samples. */
export function slopeDegrees(zWest: number, zEast: number, zNorth: number, zSouth: number, cellM: number): number {
  if (!(cellM > 0)) throw new Error("Invalid slope cell size");
  const dx = (zWest - zEast) / cellM;
  const dy = (zSouth - zNorth) / cellM;
  return Math.atan(Math.hypot(dx, dy) / 2) * 180 / Math.PI;
}

export function selectLandingSite(map: OccupancyMap, pose: Pose, maxSlopeDeg = 12): LandingAdvisory {
  const columns = new Map<string, { ix: number; iy: number; z: number }>();
  for (const cell of map.occupied()) {
    const key = `${cell.ix},${cell.iy}`;
    const previous = columns.get(key);
    if (!previous || cell.center.z > previous.z) columns.set(key, { ix: cell.ix, iy: cell.iy, z: cell.center.z });
  }
  let best: { slope: number; position: Vec3; range: number } | null = null;
  for (const column of columns.values()) {
    const west = columns.get(`${column.ix - 1},${column.iy}`);
    const east = columns.get(`${column.ix + 1},${column.iy}`);
    const north = columns.get(`${column.ix},${column.iy + 1}`);
    const south = columns.get(`${column.ix},${column.iy - 1}`);
    if (!west || !east || !north || !south) continue;
    const slope = slopeDegrees(west.z, east.z, north.z, south.z, map.resolutionM);
    const xy = map.center(column.ix, column.iy, 0);
    const site = { slope, position: { x: xy.x, y: xy.y, z: column.z }, range: Math.hypot(xy.x - pose.position.x, xy.y - pose.position.y) };
    if (!best || site.slope < best.slope - 1e-6 || (Math.abs(site.slope - best.slope) <= 1e-6 && site.range < best.range)) best = site;
  }
  const base = {
    controlAuthority: false as const,
    engagement: "none" as const,
    needsApproval: true as const,
    operatorApprovalRequired: true as const,
    advisoryOnly: true as const,
  };
  if (!best || best.slope > maxSlopeDeg) {
    return { ...base, recommendation: "no-site", slopeDeg: best?.slope ?? null, position: best?.position ?? null, reason: "No patch under the slope limit. Operator approval remains required before any flight action." };
  }
  return { ...base, recommendation: "candidate", slopeDeg: best.slope, position: best.position, reason: "Flattest observed patch is under the slope limit. This is not a landing command. Operator approval remains required." };
}
