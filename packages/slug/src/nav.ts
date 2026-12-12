/**
 * Ground route planning on a 2D cost map, and GNSS / GNSS-denied navigation.
 * A* plans a route. D*-Lite replans when cells become blocked.
 * Both are original implementations of the published algorithms
 * (Hart, Nilsson, Raphael; Koenig and Likhachev). No upstream source is copied.
 * An optional clearance grows blocked cells by the vehicle's position uncertainty.
 *
 * fuseNavigation predicts with wheel odometry and corrects with GNSS when the
 * fix is valid. A denied fix does not snap to the stale sample. Velocity
 * measurements (wheel, visual odometry, optical flow, ICP, airspeed) correct
 * the filter; the position-velocity covariance from prediction lets that
 * correction tighten position. The result is an estimate, not a drive command.
 */
import { inside, type Point, type Polygon } from "@infinitum/autonomy/geo.ts";
import {
  createVehicleFilter,
  navHealth,
  predict,
  updateGnss,
  updateVelocity,
  type NavHealth,
  type VehicleFilter,
  type VelocitySource,
} from "@infinitum/nav";

export interface Cell {
  x: number;
  y: number;
}

export interface CostMap {
  width: number;
  height: number;
  resolutionM: number;
  originX: number;
  originY: number;
  cost: Float64Array;
}

const DIRS: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
];

export function makeCostMap(width: number, height: number, resolutionM = 1, originX = 0, originY = 0): CostMap {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 256 || height > 256) {
    throw new Error("cost map size is out of range");
  }
  if (!(resolutionM > 0)) throw new Error("invalid resolution");
  return { width, height, resolutionM, originX, originY, cost: new Float64Array(width * height).fill(1) };
}

export function setCost(map: CostMap, x: number, y: number, cost: number): void {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= map.width || y >= map.height) return;
  map.cost[y * map.width + x] = cost;
}

export function getCost(map: CostMap, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return Infinity;
  return map.cost[y * map.width + x] ?? Infinity;
}

function hardBlocked(map: CostMap, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
  return !Number.isFinite(map.cost[y * map.width + x]!);
}

/** True when the cell is blocked, or within `clearanceM` of a blocked cell. */
export function blockedWithClearance(map: CostMap, x: number, y: number, clearanceM: number): boolean {
  if (!Number.isFinite(clearanceM) || clearanceM < 0) throw new Error("invalid clearance");
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return true;
  if (hardBlocked(map, x, y)) return true;
  if (clearanceM === 0) return false;
  const reach = Math.ceil(clearanceM / map.resolutionM);
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (Math.hypot(dx, dy) * map.resolutionM <= clearanceM + 1e-9 && hardBlocked(map, x + dx, y + dy)) return true;
    }
  }
  return false;
}

/** Mark cell centres that fall inside a no-go polygon as blocked. */
export function rasterNoGo(map: CostMap, zones: readonly Polygon[]): void {
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const point: Point = {
        x: map.originX + (x + 0.5) * map.resolutionM,
        y: map.originY + (y + 0.5) * map.resolutionM,
      };
      if (zones.some((zone) => inside(point, zone))) setCost(map, x, y, Infinity);
    }
  }
}

function heuristic(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  const diagonal = Math.min(dx, dy);
  return diagonal * Math.SQRT2 + (Math.max(dx, dy) - diagonal);
}

function stepCost(map: CostMap, ax: number, ay: number, bx: number, by: number, clearanceM = 0): number {
  if (blockedWithClearance(map, ax, ay, clearanceM) || blockedWithClearance(map, bx, by, clearanceM)) return Infinity;
  if (ax !== bx && ay !== by) {
    if (blockedWithClearance(map, ax, by, clearanceM) || blockedWithClearance(map, bx, ay, clearanceM)) return Infinity;
  }
  const ca = getCost(map, ax, ay);
  const cb = getCost(map, bx, by);
  if (!Number.isFinite(ca) || !Number.isFinite(cb)) return Infinity;
  return Math.hypot(bx - ax, by - ay) * ((ca + cb) / 2);
}

export function planAStar(map: CostMap, start: Cell, goal: Cell, clearanceM = 0): Cell[] | null {
  if (blockedWithClearance(map, start.x, start.y, clearanceM) || blockedWithClearance(map, goal.x, goal.y, clearanceM)) return null;
  if (start.x === goal.x && start.y === goal.y) return [{ x: start.x, y: start.y }];
  const key = (x: number, y: number) => y * map.width + x;
  const gScore = new Float64Array(map.width * map.height).fill(Infinity);
  const parent = new Int32Array(map.width * map.height).fill(-1);
  const startKey = key(start.x, start.y);
  gScore[startKey] = 0;
  const open: { x: number; y: number; g: number; f: number }[] = [
    { x: start.x, y: start.y, g: 0, f: heuristic(start.x, start.y, goal.x, goal.y) },
  ];
  while (open.length) {
    let best = 0;
    for (let i = 1; i < open.length; i++) if (open[i]!.f < open[best]!.f) best = i;
    const current = open.splice(best, 1)[0]!;
    const currentKey = key(current.x, current.y);
    if (current.g !== gScore[currentKey]) continue;
    if (current.x === goal.x && current.y === goal.y) {
      const path: Cell[] = [];
      let cursor = currentKey;
      while (cursor !== -1) {
        path.push({ x: cursor % map.width, y: Math.floor(cursor / map.width) });
        cursor = parent[cursor]!;
      }
      path.reverse();
      return path;
    }
    for (const [dx, dy] of DIRS) {
      const nx = current.x + dx;
      const ny = current.y + dy;
      const move = stepCost(map, current.x, current.y, nx, ny, clearanceM);
      if (!Number.isFinite(move)) continue;
      const nextKey = key(nx, ny);
      const nextG = current.g + move;
      if (nextG + 1e-9 < gScore[nextKey]!) {
        gScore[nextKey] = nextG;
        parent[nextKey] = currentKey;
        open.push({ x: nx, y: ny, g: nextG, f: nextG + heuristic(nx, ny, goal.x, goal.y) });
      }
    }
  }
  return null;
}

interface QueueEntry {
  k: number;
  k2: number;
  x: number;
  y: number;
}

/**
 * D*-Lite over the same 8-connected cost map.
 * The search runs from the goal back to the vehicle. `block` raises cells
 * to infinity and repairs the path instead of planning from scratch.
 */
export class DStarLite {
  private readonly g: Float64Array;
  private readonly rhs: Float64Array;
  private km = 0;
  private start: Cell;
  private readonly queue: QueueEntry[] = [];
  private readonly map: CostMap;
  private readonly goal: Cell;
  private readonly clearanceM: number;

  constructor(map: CostMap, start: Cell, goal: Cell, clearanceM = 0) {
    this.map = map;
    this.goal = goal;
    this.clearanceM = clearanceM;
    this.g = new Float64Array(map.width * map.height).fill(Infinity);
    this.rhs = new Float64Array(map.width * map.height).fill(Infinity);
    this.start = { x: start.x, y: start.y };
    if (blockedWithClearance(map, goal.x, goal.y, clearanceM)) throw new Error("goal is blocked");
    this.rhs[this.id(goal)] = 0;
    this.insert(goal);
    this.compute();
  }

  path(): Cell[] | null {
    if (!this.consistentEnough(this.g[this.id(this.start)]!, this.rhs[this.id(this.start)]!) && !Number.isFinite(this.g[this.id(this.start)]!)) {
      return null;
    }
    if (!Number.isFinite(this.g[this.id(this.start)]!)) return null;
    const path: Cell[] = [{ x: this.start.x, y: this.start.y }];
    let current = this.start;
    const cap = this.map.width * this.map.height;
    for (let step = 0; step < cap; step++) {
      if (current.x === this.goal.x && current.y === this.goal.y) return path;
      let best: Cell | null = null;
      let bestValue = Infinity;
      for (const neighbor of this.neighbors(current)) {
        const cost = stepCost(this.map, current.x, current.y, neighbor.x, neighbor.y, this.clearanceM);
        if (!Number.isFinite(cost)) continue;
        const value = cost + this.g[this.id(neighbor)]!;
        if (value < bestValue) {
          bestValue = value;
          best = neighbor;
        }
      }
      if (!best || !Number.isFinite(bestValue)) return null;
      if (path.some((cell) => cell.x === best!.x && cell.y === best!.y)) return null;
      path.push(best);
      current = best;
    }
    return null;
  }

  /** Block cells and repair the route. Returns the new path, or null when none remains. */
  block(cells: readonly Cell[]): Cell[] | null {
    for (const cell of cells) setCost(this.map, cell.x, cell.y, Infinity);
    const touched = new Map<string, Cell>();
    for (const cell of cells) {
      touched.set(`${cell.x},${cell.y}`, cell);
      for (const neighbor of this.neighborsIncludingBlocked(cell)) touched.set(`${neighbor.x},${neighbor.y}`, neighbor);
    }
    for (const cell of touched.values()) this.update(cell);
    this.compute();
    return this.path();
  }

  private id(cell: Cell): number {
    return cell.y * this.map.width + cell.x;
  }

  private consistentEnough(a: number, b: number): boolean {
    if (!Number.isFinite(a) && !Number.isFinite(b)) return true;
    return Math.abs(a - b) <= 1e-6;
  }

  private keyOf(cell: Cell): [number, number] {
    const minimum = Math.min(this.g[this.id(cell)]!, this.rhs[this.id(cell)]!);
    return [minimum + heuristic(cell.x, cell.y, this.start.x, this.start.y) + this.km, minimum];
  }

  private neighbors(cell: Cell): Cell[] {
    return this.neighborsIncludingBlocked(cell).filter((next) => !blockedWithClearance(this.map, next.x, next.y, this.clearanceM));
  }

  private neighborsIncludingBlocked(cell: Cell): Cell[] {
    const out: Cell[] = [];
    for (const [dx, dy] of DIRS) {
      const nx = cell.x + dx;
      const ny = cell.y + dy;
      if (nx < 0 || ny < 0 || nx >= this.map.width || ny >= this.map.height) continue;
      if (dx !== 0 && dy !== 0) {
        if (blockedWithClearance(this.map, cell.x, ny, this.clearanceM) || blockedWithClearance(this.map, nx, cell.y, this.clearanceM)) continue;
      }
      out.push({ x: nx, y: ny });
    }
    return out;
  }

  private update(cell: Cell): void {
    const index = this.id(cell);
    const isGoal = cell.x === this.goal.x && cell.y === this.goal.y;
    if (!isGoal) {
      let minimum = Infinity;
      for (const neighbor of this.neighbors(cell)) {
        const cost = stepCost(this.map, cell.x, cell.y, neighbor.x, neighbor.y, this.clearanceM);
        if (!Number.isFinite(cost)) continue;
        minimum = Math.min(minimum, cost + this.g[this.id(neighbor)]!);
      }
      this.rhs[index] = minimum;
    }
    this.remove(cell);
    if (!this.consistentEnough(this.g[index]!, this.rhs[index]!)) this.insert(cell);
  }

  private insert(cell: Cell): void {
    const [k, k2] = this.keyOf(cell);
    this.queue.push({ k, k2, x: cell.x, y: cell.y });
  }

  private remove(cell: Cell): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const entry = this.queue[i]!;
      if (entry.x === cell.x && entry.y === cell.y) this.queue.splice(i, 1);
    }
  }

  private peek(): QueueEntry | null {
    if (!this.queue.length) return null;
    let best = 0;
    for (let i = 1; i < this.queue.length; i++) {
      const candidate = this.queue[i]!;
      const current = this.queue[best]!;
      if (candidate.k < current.k - 1e-9 || (Math.abs(candidate.k - current.k) <= 1e-9 && candidate.k2 < current.k2)) best = i;
    }
    return this.queue[best]!;
  }

  private pop(): QueueEntry {
    const top = this.peek();
    if (!top) throw new Error("empty D* queue");
    const index = this.queue.indexOf(top);
    this.queue.splice(index, 1);
    return top;
  }

  private compute(): void {
    const cap = this.map.width * this.map.height * 32;
    for (let step = 0; step < cap; step++) {
      const top = this.peek();
      if (!top) return;
      const startKey = this.keyOf(this.start);
      const startId = this.id(this.start);
      const topBetter = top.k < startKey[0] - 1e-9 || (Math.abs(top.k - startKey[0]) <= 1e-9 && top.k2 < startKey[1] - 1e-9);
      const inconsistent = !this.consistentEnough(this.rhs[startId]!, this.g[startId]!);
      if (!topBetter && !inconsistent) return;
      const popped = this.pop();
      const fresh = this.keyOf(popped);
      if (popped.k < fresh[0] - 1e-9 || (Math.abs(popped.k - fresh[0]) <= 1e-9 && popped.k2 < fresh[1] - 1e-9)) {
        this.queue.push({ k: fresh[0], k2: fresh[1], x: popped.x, y: popped.y });
        continue;
      }
      const cell = { x: popped.x, y: popped.y };
      const index = this.id(cell);
      if (this.g[index]! > this.rhs[index]!) {
        this.g[index] = this.rhs[index]!;
        for (const neighbor of this.neighborsIncludingBlocked(cell)) this.update(neighbor);
      } else {
        this.g[index] = Infinity;
        this.update(cell);
        for (const neighbor of this.neighborsIncludingBlocked(cell)) this.update(neighbor);
      }
    }
    throw new Error("D* Lite did not settle");
  }
}

export interface Pose2 {
  x: number;
  y: number;
  headingRad: number;
}

export interface GnssFix {
  x: number;
  y: number;
  valid: boolean;
  /** Position variance, m². Defaults to 1. */
  variance?: number;
}

export interface Odometry {
  distanceM: number;
  headingRad: number;
}

export interface VelocityReading {
  vx: number;
  vy: number;
  variance: number;
  source: VelocitySource;
}

export interface FuseOptions {
  filter?: VehicleFilter;
  /** Seconds covered by this odometry sample. Defaults to 1. */
  dtS?: number;
  velocity?: VelocityReading;
  /** 95% position error at or above this, metres, is degraded navigation. */
  degradedSigma95M?: number;
}

export interface FuseResult extends NavHealth {
  pose: Pose2;
  source: "gnss" | "gnss-denied";
  filter: VehicleFilter;
  kalmanGain: number[][] | null;
  rejected: boolean;
}

/** Open-loop odometry integral. The GNSS-denied branch used to return this and stop. */
export function deadReckonPose(previous: Pose2, odom: Odometry): Pose2 {
  if (!Number.isFinite(odom.distanceM) || odom.distanceM < 0 || !Number.isFinite(odom.headingRad)) throw new Error("invalid odometry");
  return {
    x: previous.x + odom.distanceM * Math.cos(odom.headingRad),
    y: previous.y + odom.distanceM * Math.sin(odom.headingRad),
    headingRad: odom.headingRad,
  };
}

/**
 * GNSS when the fix is valid. Otherwise the vehicle-state filter.
 * A denied fix never invents a position from the stale GNSS sample.
 * Pass `options.filter` from the previous result so covariance carries forward.
 */
export function fuseNavigation(previous: Pose2, gnss: GnssFix | null, odom: Odometry, options: FuseOptions = {}): FuseResult {
  const open = deadReckonPose(previous, odom);
  const dt = options.dtS ?? 1;
  if (!Number.isFinite(dt) || dt <= 0 || dt > 5) throw new Error("tick dt is out of range");
  let filter = options.filter ?? createVehicleFilter({
    axes: 2,
    heading: true,
    position: [previous.x, previous.y],
    velocity: [0, 0],
    headingRad: previous.headingRad,
    positionVariance: 4,
    velocityVariance: 1,
    headingVariance: 0.05,
    processNoise: 0.3,
    headingProcessNoise: 0.01,
    degradedSigma95M: options.degradedSigma95M ?? 25,
  });
  let rejected = false;
  let gain: number[][] | null = null;
  filter = predict(filter, {
    dt,
    odometry: [open.x - previous.x, open.y - previous.y],
    headingRad: odom.headingRad,
  });
  let source: FuseResult["source"] = "gnss-denied";
  if (gnss?.valid) {
    if (!Number.isFinite(gnss.x) || !Number.isFinite(gnss.y)) throw new Error("invalid GNSS fix");
    const position = updateGnss(filter, [gnss.x, gnss.y], gnss.variance ?? 1);
    filter = position.filter;
    source = "gnss";
    if (position.accepted) gain = position.gain;
    else rejected = true;
  }
  if (options.velocity) {
    const velocity = updateVelocity(filter, [options.velocity.vx, options.velocity.vy], options.velocity.variance, options.velocity.source);
    filter = velocity.filter;
    if (velocity.accepted) gain = velocity.gain;
    else rejected = true;
  }
  const health = navHealth(filter);
  return {
    pose: { x: filter.x[0]!, y: filter.x[1]!, headingRad: filter.x[4]! },
    source,
    filter,
    kalmanGain: gain ?? filter.lastGain,
    rejected,
    ...health,
  };
}

/** Sonar hold freezes the index. A blocked next cell asks for a replan. Neither picks a weapon. */
export function avoidStep(path: readonly Cell[], index: number, map: CostMap, sonarHold: boolean): { index: number; action: "advance" | "hold" | "replan" } {
  if (sonarHold) return { index, action: "hold" };
  const next = path[index + 1];
  if (!next) return { index, action: "hold" };
  if (!Number.isFinite(getCost(map, next.x, next.y))) return { index, action: "replan" };
  return { index: index + 1, action: "advance" };
}
