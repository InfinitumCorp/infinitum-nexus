/**
 * OctoMap-style occupancy octree.
 * Log-odds hits and misses, clamped. Independent implementation: the OctoMap
 * library is not vendored and no upstream source is copied.
 */
import { dist, type Vec3 } from "./math.ts";

const HIT_LOG = Math.log(0.7 / 0.3);
const MISS_LOG = Math.log(0.4 / 0.6);
const LOG_MIN = -2;
const LOG_MAX = 3.5;

interface Node {
  logOdds: number;
  children: Array<Node | null> | null;
}

export interface OccupiedCell {
  center: Vec3;
  logOdds: number;
  ix: number;
  iy: number;
  iz: number;
  vehicles: string[];
}

function emptyChildren(): Array<Node | null> {
  return [null, null, null, null, null, null, null, null];
}

/** Voxels a segment crosses. Parameter t is 0 at `a` and 1 at `b`. */
export function voxelsAlongRay(a: Vec3, b: Vec3, resolution: number, origin: number, n: number): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  const push = (ix: number, iy: number, iz: number) => {
    if (ix < 0 || iy < 0 || iz < 0 || ix >= n || iy >= n || iz >= n) return false;
    const last = out[out.length - 1];
    if (last && last[0] === ix && last[1] === iy && last[2] === iz) return true;
    out.push([ix, iy, iz]);
    return out.length < n * 3;
  };
  let ix = Math.floor((a.x - origin) / resolution);
  let iy = Math.floor((a.y - origin) / resolution);
  let iz = Math.floor((a.z - origin) / resolution);
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const sz = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const invX = dx === 0 ? Infinity : 1 / dx;
  const invY = dy === 0 ? Infinity : 1 / dy;
  const invZ = dz === 0 ? Infinity : 1 / dz;
  const tMax = (i: number, s: number, p: number, inv: number) => {
    if (s === 0) return Infinity;
    const boundary = origin + (s > 0 ? (i + 1) * resolution : i * resolution);
    return (boundary - p) * inv;
  };
  let tMaxX = tMax(ix, sx, a.x, invX);
  let tMaxY = tMax(iy, sy, a.y, invY);
  let tMaxZ = tMax(iz, sz, a.z, invZ);
  const tDeltaX = sx === 0 ? Infinity : resolution * Math.abs(invX);
  const tDeltaY = sy === 0 ? Infinity : resolution * Math.abs(invY);
  const tDeltaZ = sz === 0 ? Infinity : resolution * Math.abs(invZ);
  for (let step = 0; step < n * 3; step++) {
    if (!push(ix, iy, iz)) break;
    const t = Math.min(tMaxX, tMaxY, tMaxZ);
    if (t > 1) break;
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) { ix += sx; tMaxX += tDeltaX; }
    else if (tMaxY <= tMaxZ) { iy += sy; tMaxY += tDeltaY; }
    else { iz += sz; tMaxZ += tDeltaZ; }
  }
  return out;
}

export class OccupancyMap {
  readonly resolutionM: number;
  readonly depth: number;
  readonly sizeM: number;
  readonly origin: number;
  private readonly root: Node = { logOdds: 0, children: null };
  private readonly provenance = new Map<string, string[]>();
  private leafCount = 0;

  constructor(resolutionM = 0.5, depth = 8) {
    if (!Number.isFinite(resolutionM) || resolutionM < 0.05 || resolutionM > 5) throw new Error("Invalid occupancy resolution");
    if (!Number.isInteger(depth) || depth < 4 || depth > 10) throw new Error("Invalid occupancy depth");
    this.resolutionM = resolutionM;
    this.depth = depth;
    this.sizeM = resolutionM * 2 ** depth;
    this.origin = -this.sizeM / 2;
  }

  get leaves(): number {
    return this.leafCount;
  }

  index(p: Vec3): [number, number, number] | null {
    const n = 2 ** this.depth;
    const ix = Math.floor((p.x - this.origin) / this.resolutionM);
    const iy = Math.floor((p.y - this.origin) / this.resolutionM);
    const iz = Math.floor((p.z - this.origin) / this.resolutionM);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= n || iy >= n || iz >= n) return null;
    return [ix, iy, iz];
  }

  center(ix: number, iy: number, iz: number): Vec3 {
    const r = this.resolutionM;
    return {
      x: this.origin + (ix + 0.5) * r,
      y: this.origin + (iy + 0.5) * r,
      z: this.origin + (iz + 0.5) * r,
    };
  }

  /**
   * Carve free space from `from` toward `to`. When `hit` is true the end cell is occupied.
   * A max-range miss passes `hit: false` and does not invent an obstacle.
   */
  insertRay(from: Vec3, to: Vec3, hit: boolean, vehicle?: string): void {
    if (!this.index(from)) throw new Error("Sensor origin is outside the occupancy volume");
    const end = this.index(to);
    const cells = voxelsAlongRay(from, to, this.resolutionM, this.origin, 2 ** this.depth);
    for (const cell of cells) {
      if (end && cell[0] === end[0] && cell[1] === end[1] && cell[2] === end[2]) continue;
      this.bump(cell[0], cell[1], cell[2], MISS_LOG);
    }
    if (!end) return;
    this.bump(end[0], end[1], end[2], hit ? HIT_LOG : MISS_LOG, hit ? vehicle : undefined);
  }

  logOddsAt(p: Vec3): number {
    const idx = this.index(p);
    if (!idx) return 0;
    return this.leaf(idx[0], idx[1], idx[2], false)?.logOdds ?? 0;
  }

  probabilityAt(p: Vec3): number {
    const l = this.logOddsAt(p);
    return 1 / (1 + Math.exp(-l));
  }

  observed(p: Vec3): boolean {
    const idx = this.index(p);
    if (!idx) return false;
    return this.leaf(idx[0], idx[1], idx[2], false) !== null;
  }

  vehiclesAt(ix: number, iy: number, iz: number): string[] {
    return [...(this.provenance.get(`${ix},${iy},${iz}`) ?? [])];
  }

  occupied(): OccupiedCell[] {
    const cells: OccupiedCell[] = [];
    for (const [ix, iy, iz, logOdds] of this.voxels()) {
      if (logOdds <= 0) continue;
      cells.push({ center: this.center(ix, iy, iz), logOdds, ix, iy, iz, vehicles: this.vehiclesAt(ix, iy, iz) });
    }
    cells.sort((a, b) => b.logOdds - a.logOdds || a.ix - b.ix || a.iy - b.iy || a.iz - b.iz);
    return cells;
  }

  voxels(): Array<[number, number, number, number]> {
    const out: Array<[number, number, number, number]> = [];
    this.collect(this.root, 0, 0, 0, this.depth, out);
    return out;
  }

  /** Add another vehicle's log-odds into this map. Frames must already share the local datum. */
  absorb(other: OccupancyMap, vehicle: string): void {
    if (other.resolutionM !== this.resolutionM || other.depth !== this.depth) throw new Error("Occupancy resolution mismatch");
    for (const [ix, iy, iz, logOdds] of other.voxels()) {
      this.bump(ix, iy, iz, logOdds);
      const ids = other.vehiclesAt(ix, iy, iz);
      this.note(ix, iy, iz, ids.length ? ids : [vehicle]);
    }
  }

  static fromVoxels(resolutionM: number, depth: number, voxels: Array<[number, number, number, number]>, vehicle?: string): OccupancyMap {
    const map = new OccupancyMap(resolutionM, depth);
    const n = 2 ** depth;
    for (const voxel of voxels) {
      if (voxel.length !== 4 || voxel.some((part) => typeof part !== "number" || !Number.isFinite(part))) throw new Error("Invalid voxel");
      const [ix, iy, iz, logOdds] = voxel;
      if (!Number.isInteger(ix) || !Number.isInteger(iy) || !Number.isInteger(iz) || ix < 0 || iy < 0 || iz < 0 || ix >= n || iy >= n || iz >= n) throw new Error("Voxel index is outside the volume");
      const leaf = map.leaf(ix, iy, iz, true)!;
      leaf.logOdds = Math.max(LOG_MIN, Math.min(LOG_MAX, logOdds));
      if (vehicle && leaf.logOdds > 0) map.note(ix, iy, iz, [vehicle]);
    }
    return map;
  }

  nearestOccupied(to: Vec3): OccupiedCell | null {
    const cells = this.occupied();
    if (!cells.length) return null;
    return cells.reduce((best, cell) => dist(cell.center, to) < dist(best.center, to) ? cell : best);
  }

  private bump(ix: number, iy: number, iz: number, delta: number, vehicle?: string): void {
    const leaf = this.leaf(ix, iy, iz, true)!;
    const before = leaf.logOdds;
    leaf.logOdds = Math.max(LOG_MIN, Math.min(LOG_MAX, before + delta));
    if (vehicle) this.note(ix, iy, iz, [vehicle]);
  }

  private note(ix: number, iy: number, iz: number, vehicles: string[]): void {
    const key = `${ix},${iy},${iz}`;
    const list = this.provenance.get(key) ?? [];
    for (const vehicle of vehicles) {
      if (!list.includes(vehicle) && list.length < 8) list.push(vehicle);
    }
    this.provenance.set(key, list);
  }

  private leaf(ix: number, iy: number, iz: number, create: boolean): Node | null {
    let node = this.root;
    for (let level = this.depth - 1; level >= 0; level--) {
      const bit = 1 << level;
      const idx = (ix & bit ? 1 : 0) | (iy & bit ? 2 : 0) | (iz & bit ? 4 : 0);
      if (!node.children) {
        if (!create) return null;
        node.children = emptyChildren();
      }
      let next = node.children[idx];
      if (!next) {
        if (!create) return null;
        if (level === 0 && this.leafCount >= 8192) throw new Error("Occupancy cap exceeded");
        next = { logOdds: 0, children: null };
        node.children[idx] = next;
        if (level === 0) this.leafCount += 1;
      }
      node = next;
    }
    return node;
  }

  private collect(node: Node, ix: number, iy: number, iz: number, level: number, out: Array<[number, number, number, number]>): void {
    if (level === 0) {
      if (node.logOdds !== 0) out.push([ix, iy, iz, node.logOdds]);
      return;
    }
    if (!node.children) return;
    const bit = 1 << (level - 1);
    for (let child = 0; child < 8; child++) {
      const next = node.children[child];
      if (!next) continue;
      this.collect(next, ix | (child & 1 ? bit : 0), iy | (child & 2 ? bit : 0), iz | (child & 4 ? bit : 0), level - 1, out);
    }
  }
}
