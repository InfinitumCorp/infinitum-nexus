/**
 * Point-to-plane scan alignment.
 *
 * Apache-2.0. The rejection gates follow NASA Astrobee
 * `localization/point_cloud_common/include/point_cloud_common/point_to_plane_icp_params.h`
 * at commit bf43a42d5f89bf0679e51ab25e7a9b7800313e9c (median-distance factor,
 * surface-normal angle, fitness threshold). The linear step is the classic
 * point-to-plane objective that Astrobee runs through PCL. Neither Astrobee
 * nor PCL is linked. This does not command a vehicle.
 */
import { cross, dist, matrixToYpr, mulMat, mulMatVec, sub, transformPoint, yprToMatrix, type Pose, type Vec3 } from "./math.ts";

export interface PlaneRegistration {
  pose: Pose;
  fitnessM: number;
  converged: boolean;
  iterations: number;
  inliers: number;
}

function jacobi3(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const A = matrix.map((row) => row.slice());
  const V: number[][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let iter = 0; iter < 24; iter++) {
    let p = 0, q = 1, max = 0;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const value = Math.abs(A[i]![j]!);
      if (value > max) { max = value; p = i; q = j; }
    }
    if (max < 1e-12) break;
    const app = A[p]![p]!, aqq = A[q]![q]!, apq = A[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = Math.sign(tau || 1) / (Math.abs(tau) + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;
    A[p]![p] = app - t * apq;
    A[q]![q] = aqq + t * apq;
    A[p]![q] = 0;
    A[q]![p] = 0;
    for (let k = 0; k < 3; k++) {
      if (k === p || k === q) continue;
      const aik = A[k]![p]!, aiq = A[k]![q]!;
      const nextP = c * aik - s * aiq;
      const nextQ = s * aik + c * aiq;
      A[k]![p] = nextP; A[p]![k] = nextP;
      A[k]![q] = nextQ; A[q]![k] = nextQ;
    }
    for (let k = 0; k < 3; k++) {
      const vip = V[k]![p]!, viq = V[k]![q]!;
      V[k]![p] = c * vip - s * viq;
      V[k]![q] = s * vip + c * viq;
    }
  }
  return { values: [A[0]![0]!, A[1]![1]!, A[2]![2]!], vectors: V };
}

function nearest(points: Vec3[], query: Vec3, limit: number): Vec3[] {
  return points
    .map((point) => ({ point, d: dist(point, query) }))
    .filter((item) => item.d > 1e-9)
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map((item) => item.point);
}

/** Smallest-eigenvector normal of the local neighborhood, flipped toward `view`. */
export function estimateNormal(points: Vec3[], query: Vec3, view: Vec3): Vec3 | null {
  const neighbors = nearest(points, query, 8);
  if (neighbors.length < 4) return null;
  const mean = neighbors.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y, z: sum.z + point.z }), { x: 0, y: 0, z: 0 });
  mean.x /= neighbors.length; mean.y /= neighbors.length; mean.z /= neighbors.length;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const point of neighbors) {
    const d = sub(point, mean);
    C[0]![0] += d.x * d.x; C[0]![1] += d.x * d.y; C[0]![2] += d.x * d.z;
    C[1]![0] += d.y * d.x; C[1]![1] += d.y * d.y; C[1]![2] += d.y * d.z;
    C[2]![0] += d.z * d.x; C[2]![1] += d.z * d.y; C[2]![2] += d.z * d.z;
  }
  const eigen = jacobi3(C);
  let axis = 0;
  for (let i = 1; i < 3; i++) if (eigen.values[i]! < eigen.values[axis]!) axis = i;
  let normal = { x: eigen.vectors[0]![axis]!, y: eigen.vectors[1]![axis]!, z: eigen.vectors[2]![axis]! };
  const toward = sub(view, query);
  if (normal.x * toward.x + normal.y * toward.y + normal.z * toward.z < 0) normal = { x: -normal.x, y: -normal.y, z: -normal.z };
  const length = Math.hypot(normal.x, normal.y, normal.z) || 1;
  return { x: normal.x / length, y: normal.y / length, z: normal.z / length };
}

function solve6(normal: number[][], rhs: number[]): number[] | null {
  const rows = normal.map((row, index) => [...row, rhs[index]!]);
  for (let col = 0; col < 6; col++) {
    let pivot = col;
    for (let row = col + 1; row < 6; row++) if (Math.abs(rows[row]![col]!) > Math.abs(rows[pivot]![col]!)) pivot = row;
    if (Math.abs(rows[pivot]![col]!) < 1e-10) return null;
    const swap = rows[col]!;
    rows[col] = rows[pivot]!;
    rows[pivot] = swap;
    const scale = rows[col]![col]!;
    for (let c = col; c <= 6; c++) rows[col]![c]! /= scale;
    for (let row = 0; row < 6; row++) {
      if (row === col) continue;
      const factor = rows[row]![col]!;
      for (let c = col; c <= 6; c++) rows[row]![c]! -= factor * rows[col]![c]!;
    }
  }
  return rows.map((row) => row[6]!);
}

function composeSmall(pose: Pose, twist: number[]): Pose {
  const [wx, wy, wz, tx, ty, tz] = twist as [number, number, number, number, number, number];
  const dR = [
    [1, -wz, wy],
    [wz, 1, -wx],
    [-wy, wx, 1],
  ];
  const rotation = mulMat(dR, yprToMatrix(pose.yaw, pose.pitch, pose.roll));
  const rotated = mulMatVec(dR, pose.position);
  return { position: { x: rotated.x + tx, y: rotated.y + ty, z: rotated.z + tz }, ...matrixToYpr(rotation) };
}

/**
 * Align `source` (sensor frame) to `target` (map frame). `init` is the prior pose.
 * Correspondences farther than `medianFactor` times the median distance are dropped,
 * and pairs whose normals disagree by more than `normalDotMin` are dropped.
 */
export function registerPointToPlane(source: Vec3[], target: Vec3[], init: Pose, options: { maxIterations?: number; maxCorrespondenceM?: number; medianFactor?: number; normalDotMin?: number; fitnessLimitM?: number } = {}): PlaneRegistration {
  const maxIterations = options.maxIterations ?? 15;
  const maxCorrespondenceM = options.maxCorrespondenceM ?? 1.25;
  const medianFactor = options.medianFactor ?? 3;
  const normalDotMin = options.normalDotMin ?? 0.7;
  const fitnessLimitM = options.fitnessLimitM ?? 0.25;
  if (source.length < 12 || target.length < 12) return { pose: init, fitnessM: Number.POSITIVE_INFINITY, converged: false, iterations: 0, inliers: 0 };
  const view = { x: init.position.x, y: init.position.y, z: init.position.z + 5 };
  const targetNormals = target.map((point) => estimateNormal(target, point, view));
  let pose = init;
  let fitness = Number.POSITIVE_INFINITY;
  let inliers = 0;
  let iterations = 0;
  for (let iter = 0; iter < maxIterations; iter++) {
    iterations = iter + 1;
    const current = source.map((point) => transformPoint(pose, point));
    const pairs: Array<{ p: Vec3; q: Vec3; n: Vec3; d: number }> = [];
    for (let i = 0; i < current.length; i++) {
      const point = current[i]!;
      let best = -1;
      let bestD = maxCorrespondenceM;
      for (let j = 0; j < target.length; j++) {
        const d = dist(point, target[j]!);
        if (d < bestD) { bestD = d; best = j; }
      }
      if (best < 0 || !targetNormals[best]) continue;
      const sourceNormal = estimateNormal(current, point, view);
      const targetNormal = targetNormals[best]!;
      if (sourceNormal && sourceNormal.x * targetNormal.x + sourceNormal.y * targetNormal.y + sourceNormal.z * targetNormal.z < normalDotMin) continue;
      pairs.push({ p: point, q: target[best]!, n: targetNormal, d: bestD });
    }
    if (pairs.length < 8) return { pose, fitnessM: fitness, converged: false, iterations, inliers: pairs.length };
    const distances = pairs.map((pair) => pair.d).sort((a, b) => a - b);
    const median = distances[Math.floor(distances.length / 2)]!;
    const kept = pairs.filter((pair) => pair.d <= Math.max(median * medianFactor, 1e-3));
    if (kept.length < 8) return { pose, fitnessM: fitness, converged: false, iterations, inliers: kept.length };
    const ata = Array.from({ length: 6 }, () => Array(6).fill(0));
    const atb = Array(6).fill(0);
    let residual = 0;
    for (const pair of kept) {
      const pxn = cross(pair.p, pair.n);
      const row = [pxn.x, pxn.y, pxn.z, pair.n.x, pair.n.y, pair.n.z];
      const delta = sub(pair.p, pair.q);
      const r = -(pair.n.x * delta.x + pair.n.y * delta.y + pair.n.z * delta.z);
      residual += Math.abs(r);
      for (let a = 0; a < 6; a++) {
        atb[a] += row[a]! * r;
        for (let b = 0; b < 6; b++) ata[a]![b] += row[a]! * row[b]!;
      }
    }
    const twist = solve6(ata, atb);
    if (!twist) return { pose, fitnessM: fitness, converged: false, iterations, inliers: kept.length };
    pose = composeSmall(pose, twist);
    fitness = residual / kept.length;
    inliers = kept.length;
    const step = Math.hypot(twist[0]!, twist[1]!, twist[2]!, twist[3]!, twist[4]!, twist[5]!);
    if (step < 1e-3) return { pose, fitnessM: fitness, converged: fitness <= fitnessLimitM, iterations, inliers };
  }
  return { pose, fitnessM: fitness, converged: fitness <= fitnessLimitM, iterations, inliers };
}
