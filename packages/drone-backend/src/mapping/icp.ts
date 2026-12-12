/**
 * Scan registration.
 * Curvature split is LOAM-style feature selection on an azimuth-ordered scan.
 * Alignment is point-to-point ICP (Horn closed form). Neither LOAM nor PCL is vendored.
 */
import { add, det3, dist, matrixToYpr, mulMat, mulMatVec, sub, transformPoint, yprToMatrix, type Pose, type Vec3 } from "./math.ts";

export interface Rigid {
  rotation: number[][];
  translation: Vec3;
}

function jacobi(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length;
  const A = matrix.map((row) => row.slice());
  const V: number[][] = Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, col) => (row === col ? 1 : 0)));
  for (let iter = 0; iter < 48; iter++) {
    let p = 0, q = 1, max = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const value = Math.abs(A[i]![j]!);
        if (value > max) { max = value; p = i; q = j; }
      }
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
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const aik = A[k]![p]!, aiq = A[k]![q]!;
      const nextP = c * aik - s * aiq;
      const nextQ = s * aik + c * aiq;
      A[k]![p] = nextP; A[p]![k] = nextP;
      A[k]![q] = nextQ; A[q]![k] = nextQ;
    }
    for (let k = 0; k < n; k++) {
      const vip = V[k]![p]!, viq = V[k]![q]!;
      V[k]![p] = c * vip - s * viq;
      V[k]![q] = s * vip + c * viq;
    }
  }
  return { values: A.map((row, i) => row[i]!), vectors: V };
}

function quatToMatrix(q: number[]): number[][] {
  const length = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  const w = q[0]! / length, x = q[1]! / length, y = q[2]! / length, z = q[3]! / length;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}

/** Horn absolute orientation. `source[i]` corresponds to `target[i]`. */
export function rigidAlign(source: Vec3[], target: Vec3[]): Rigid {
  if (source.length !== target.length || source.length < 3) throw new Error("Rigid alignment needs three or more paired points");
  const cs = source.reduce((s, p) => add(s, p), { x: 0, y: 0, z: 0 });
  const ct = target.reduce((s, p) => add(s, p), { x: 0, y: 0, z: 0 });
  const n = source.length;
  cs.x /= n; cs.y /= n; cs.z /= n;
  ct.x /= n; ct.y /= n; ct.z /= n;
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) {
    const a = sub(source[i]!, cs);
    const b = sub(target[i]!, ct);
    S[0]![0] += a.x * b.x; S[0]![1] += a.x * b.y; S[0]![2] += a.x * b.z;
    S[1]![0] += a.y * b.x; S[1]![1] += a.y * b.y; S[1]![2] += a.y * b.z;
    S[2]![0] += a.z * b.x; S[2]![1] += a.z * b.y; S[2]![2] += a.z * b.z;
  }
  const Sxx = S[0]![0]!, Sxy = S[0]![1]!, Sxz = S[0]![2]!;
  const Syx = S[1]![0]!, Syy = S[1]![1]!, Syz = S[1]![2]!;
  const Szx = S[2]![0]!, Szy = S[2]![1]!, Szz = S[2]![2]!;
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ];
  const eigen = jacobi(N);
  let best = 0;
  for (let i = 1; i < 4; i++) if (eigen.values[i]! > eigen.values[best]!) best = i;
  const q = [0, 1, 2, 3].map((row) => eigen.vectors[row]![best]!);
  const rotation = quatToMatrix(q);
  if (det3(rotation) < 0.5) throw new Error("Alignment produced a reflection");
  const translation = sub(ct, mulMatVec(rotation, cs));
  return { rotation, translation };
}

function applyRigid(rigid: Rigid, p: Vec3): Vec3 {
  return add(mulMatVec(rigid.rotation, p), rigid.translation);
}

function composePose(delta: Rigid, pose: Pose): Pose {
  const rotation = mulMat(delta.rotation, yprToMatrix(pose.yaw, pose.pitch, pose.roll));
  const position = add(mulMatVec(delta.rotation, pose.position), delta.translation);
  return { position, ...matrixToYpr(rotation) };
}

function rotationAngle(R: number[][]): number {
  const trace = R[0]![0]! + R[1]![1]! + R[2]![2]!;
  return Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
}

export interface Registration {
  pose: Pose;
  fitnessM: number;
  converged: boolean;
  iterations: number;
}

/**
 * Point-to-point ICP. `source` is in the sensor frame. `init` maps it into the
 * frame that `target` already occupies.
 */
export function registerPointToPoint(source: Vec3[], target: Vec3[], init: Pose, options: { maxIterations?: number; maxCorrespondenceM?: number; minInliers?: number } = {}): Registration {
  const maxIterations = options.maxIterations ?? 25;
  const maxCorrespondenceM = options.maxCorrespondenceM ?? 1.25;
  const minInliers = options.minInliers ?? 6;
  if (target.length < minInliers || source.length < minInliers) {
    return { pose: init, fitnessM: Number.POSITIVE_INFINITY, converged: false, iterations: 0 };
  }
  let pose = init;
  let fitness = Number.POSITIVE_INFINITY;
  let iterations = 0;
  for (let iter = 0; iter < maxIterations; iter++) {
    iterations = iter + 1;
    const current = source.map((point) => transformPoint(pose, point));
    const pairs: Array<{ s: Vec3; t: Vec3 }> = [];
    for (const point of current) {
      let best: Vec3 | null = null;
      let bestD = maxCorrespondenceM;
      for (const candidate of target) {
        const d = dist(point, candidate);
        if (d < bestD) { bestD = d; best = candidate; }
      }
      if (best) pairs.push({ s: point, t: best });
    }
    if (pairs.length < minInliers) return { pose, fitnessM: fitness, converged: false, iterations };
    const rigid = rigidAlign(pairs.map((pair) => pair.s), pairs.map((pair) => pair.t));
    pose = composePose(rigid, pose);
    const moved = pairs.map((pair) => dist(applyRigid(rigid, pair.s), pair.t));
    fitness = moved.reduce((sum, value) => sum + value, 0) / moved.length;
    if (Math.hypot(rigid.translation.x, rigid.translation.y, rigid.translation.z) < 1e-3 && rotationAngle(rigid.rotation) < 1e-3) {
      return { pose, fitnessM: fitness, converged: true, iterations };
    }
  }
  return { pose, fitnessM: fitness, converged: fitness < maxCorrespondenceM, iterations };
}

/** LOAM-style curvature split after ordering the scan by azimuth. */
export function curvatureFeatures(points: Vec3[]): { edges: Vec3[]; planes: Vec3[] } {
  if (points.length < 5) return { edges: [], planes: [...points] };
  const ordered = [...points].sort((a, b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x) || a.z - b.z);
  const scores: Array<{ p: Vec3; c: number }> = [];
  for (let i = 1; i < ordered.length - 1; i++) {
    const prev = ordered[i - 1]!, cur = ordered[i]!, next = ordered[i + 1]!;
    scores.push({
      p: cur,
      c: Math.hypot(prev.x + next.x - 2 * cur.x, prev.y + next.y - 2 * cur.y, prev.z + next.z - 2 * cur.z),
    });
  }
  const ranked = [...scores].sort((a, b) => a.c - b.c);
  const planeCount = Math.max(1, Math.floor(ranked.length * 0.4));
  const edgeCount = Math.max(1, Math.floor(ranked.length * 0.1));
  return {
    planes: ranked.slice(0, planeCount).map((item) => item.p),
    edges: ranked.slice(-edgeCount).map((item) => item.p),
  };
}

export function registerScan(previous: Vec3[] | null, source: Vec3[], prior: Pose): Registration & { edges: number; planes: number; cloud: Vec3[] } {
  const features = curvatureFeatures(source);
  if (!previous || previous.length < 6) {
    const cloud = source.map((point) => transformPoint(prior, point));
    return { pose: prior, fitnessM: 0, converged: true, iterations: 0, edges: features.edges.length, planes: features.planes.length, cloud };
  }
  const aligned = registerPointToPoint(source, previous, prior);
  return { ...aligned, edges: features.edges.length, planes: features.planes.length, cloud: source.map((point) => transformPoint(aligned.pose, point)) };
}
