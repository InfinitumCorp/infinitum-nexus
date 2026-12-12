/**
 * Linear vehicle-state Kalman filter.
 *
 * State is position, velocity, and an optional heading. SLUG uses two horizontal
 * axes. Air vehicles use three. Prediction integrates navigation-frame
 * acceleration, or an odometry displacement when acceleration is absent.
 * Covariance grows with the same discrete white-acceleration noise used by the
 * ARGUS constant-velocity tracker. A velocity measurement then corrects velocity
 * and, because prediction fills in the position-velocity covariance, it also
 * tightens position. That is the GNSS-denied path: position itself is not measured.
 *
 * The covariance update is the Joseph form,
 * P = (I − KH) P (I − KH)ᵀ + K R Kᵀ,
 * which stays symmetric when the gain is finite. Innovations whose NIS exceeds
 * a chi-square gate are rejected and leave the state unchanged.
 *
 * This module estimates a pose. It does not command a vehicle or approve a route.
 */
import { add, cloneMatrix, eigenSymmetric, identity, mahalanobis, matMul, matVec, scale, solve, symmetrize, transpose, zeros, type Matrix, type Vector } from "./linalg.ts";

export type AxisCount = 2 | 3;
export type VelocitySource = "wheel" | "visual-odometry" | "optical-flow" | "icp" | "airspeed";
export type NisGate = number | "chi2-95" | "chi2-99";
export type NavStateName = "nominal" | "degraded";

/** Chi-square critical values, upper tail. Public-domain constants, not a library. */
const CHI2_95 = [0, 3.841458820694124, 5.991464547107979, 7.814727903251179];
const CHI2_99 = [0, 6.6348966010212145, 9.210340371976184, 11.344866730144373];

export interface Ellipse {
  majorM: number;
  minorM: number;
  /** Radians, east-north frame, of the major axis. */
  angleRad: number;
}

export interface NavHealth {
  sigma95M: number;
  navState: NavStateName;
  degraded: boolean;
  positionCovariance: Matrix;
  ellipse1: Ellipse;
  ellipse95: Ellipse;
  /** 95% vertical half-width. Zero on a 2D filter. */
  verticalSigma95M: number;
}

export interface VehicleFilter {
  axes: AxisCount;
  heading: boolean;
  x: Vector;
  P: Matrix;
  processNoise: number[];
  headingProcessNoise: number;
  degradedSigma95M: number;
  nisGate: NisGate;
  lastGain: Matrix | null;
  lastNis: number | null;
  lastMeasurement: string | null;
  rejectedUpdates: number;
  acceptedUpdates: number;
}

export interface VehicleFilterOptions {
  axes: AxisCount;
  heading?: boolean;
  position: number[];
  velocity?: number[];
  headingRad?: number;
  /** Initial position variance, m², per axis. */
  positionVariance: number;
  velocityVariance?: number;
  headingVariance?: number;
  /**
   * White-acceleration spectral density, m²/s³, matching `packages/argus/src/kalman.ts`.
   * A scalar applies to every axis.
   */
  processNoise: number | number[];
  /** Heading random-walk intensity, rad²/s. */
  headingProcessNoise?: number;
  nisGate?: NisGate;
  /** 95% position error at or above this, in metres, is degraded navigation. */
  degradedSigma95M: number;
}

export interface PredictInput {
  dt: number;
  /** Navigation-frame acceleration, m/s². Length must equal the axis count. */
  accel?: number[];
  /**
   * Navigation-frame displacement, metres, used when acceleration is omitted.
   * The velocity mean becomes displacement / dt and the position mean advances
   * by the displacement. This is the motion model, not a second measurement.
   */
  odometry?: number[];
  /** Absolute heading for the motion model, radians. Sets the heading mean. */
  headingRad?: number;
  yawRateRadS?: number;
}

export interface UpdateOutcome {
  filter: VehicleFilter;
  accepted: boolean;
  nis: number;
  gate: number;
  gain: Matrix;
}

export interface FilterSnapshot {
  axes: AxisCount;
  heading: boolean;
  x: number[];
  P: number[][];
  processNoise: number[];
  headingProcessNoise: number;
  degradedSigma95M: number;
  nisGate: NisGate;
  lastGain: number[][] | null;
  lastNis: number | null;
  lastMeasurement: string | null;
  rejectedUpdates: number;
  acceptedUpdates: number;
  sigma95M: number;
  navState: NavStateName;
  positionCovariance: number[][];
  ellipse1: Ellipse;
  ellipse95: Ellipse;
  verticalSigma95M: number;
}

function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new Error(`${name} must be finite`);
  return value;
}

function positive(value: number, name: string): number {
  finite(value, name);
  if (!(value > 0)) throw new Error(`${name} must be positive`);
  return value;
}

function noiseVector(axes: AxisCount, processNoise: number | number[]): number[] {
  const values = typeof processNoise === "number" ? Array.from({ length: axes }, () => processNoise) : processNoise.slice();
  if (values.length !== axes) throw new Error("process noise length must match axes");
  return values.map((value, i) => positive(value, `process noise ${i}`));
}

export function wrapAngle(rad: number): number {
  if (!Number.isFinite(rad)) throw new Error("angle must be finite");
  const turn = Math.PI * 2;
  let wrapped = rad % turn;
  if (wrapped <= -Math.PI) wrapped += turn;
  else if (wrapped > Math.PI) wrapped -= turn;
  return wrapped;
}

export function stateLength(axes: AxisCount, heading: boolean): number {
  return axes * 2 + (heading ? 1 : 0);
}

export function createVehicleFilter(options: VehicleFilterOptions): VehicleFilter {
  const heading = options.heading ?? false;
  const n = stateLength(options.axes, heading);
  if (options.position.length !== options.axes) throw new Error("position length must match axes");
  const velocity = options.velocity ?? Array.from({ length: options.axes }, () => 0);
  if (velocity.length !== options.axes) throw new Error("velocity length must match axes");
  const posVar = positive(options.positionVariance, "position variance");
  const velVar = positive(options.velocityVariance ?? 1, "velocity variance");
  const x = Array.from({ length: n }, () => 0);
  for (let i = 0; i < options.axes; i++) {
    x[i] = finite(options.position[i]!, `position ${i}`);
    x[options.axes + i] = finite(velocity[i]!, `velocity ${i}`);
  }
  const P = zeros(n);
  for (let i = 0; i < options.axes; i++) {
    P[i]![i] = posVar;
    P[options.axes + i]![options.axes + i] = velVar;
  }
  if (heading) {
    x[n - 1] = wrapAngle(options.headingRad ?? 0);
    P[n - 1]![n - 1] = positive(options.headingVariance ?? 0.25, "heading variance");
  }
  return {
    axes: options.axes,
    heading,
    x,
    P,
    processNoise: noiseVector(options.axes, options.processNoise),
    headingProcessNoise: options.headingProcessNoise === undefined ? 0.01 : finite(options.headingProcessNoise, "heading process noise"),
    degradedSigma95M: positive(options.degradedSigma95M, "degraded threshold"),
    nisGate: options.nisGate ?? "chi2-99",
    lastGain: null,
    lastNis: null,
    lastMeasurement: null,
    rejectedUpdates: 0,
    acceptedUpdates: 0,
  };
}

function processQ(filter: VehicleFilter, dt: number): Matrix {
  const n = filter.x.length;
  const Q = zeros(n);
  const dt2 = dt * dt;
  const dt3 = (dt2 * dt) / 2;
  const dt4 = (dt2 * dt2) / 4;
  for (let i = 0; i < filter.axes; i++) {
    const q = filter.processNoise[i]!;
    const p = i;
    const v = filter.axes + i;
    Q[p]![p] = dt4 * q;
    Q[p]![v] = dt3 * q;
    Q[v]![p] = dt3 * q;
    Q[v]![v] = dt2 * q;
  }
  if (filter.heading) Q[n - 1]![n - 1] = Math.max(0, filter.headingProcessNoise) * dt;
  return Q;
}

export function predict(filter: VehicleFilter, input: PredictInput): VehicleFilter {
  const dt = input.dt;
  if (!Number.isFinite(dt) || dt <= 0 || dt > 60) throw new Error("dt must be a finite number of seconds in (0, 60]");
  if (input.accel && input.odometry) throw new Error("Pass acceleration or odometry, not both");
  const accel = input.accel;
  const odom = input.odometry;
  if (accel && accel.length !== filter.axes) throw new Error("acceleration length must match axes");
  if (odom && odom.length !== filter.axes) throw new Error("odometry length must match axes");
  const x = filter.x.slice();
  if (odom) {
    for (let i = 0; i < filter.axes; i++) x[filter.axes + i] = finite(odom[i]!, `odometry ${i}`) / dt;
  }
  const a = accel ?? Array.from({ length: filter.axes }, () => 0);
  for (let i = 0; i < filter.axes; i++) {
    const v = x[filter.axes + i]!;
    const ai = finite(a[i]!, `acceleration ${i}`);
    x[i] = x[i]! + v * dt + 0.5 * ai * dt * dt;
    x[filter.axes + i] = v + ai * dt;
  }
  if (filter.heading && input.headingRad !== undefined) x[x.length - 1] = wrapAngle(input.headingRad);
  else if (filter.heading && input.yawRateRadS !== undefined) {
    x[x.length - 1] = wrapAngle(x[x.length - 1]! + finite(input.yawRateRadS, "yaw rate") * dt);
  }
  const F = identity(x.length);
  for (let i = 0; i < filter.axes; i++) F[i]![filter.axes + i] = dt;
  const predicted = add(matMul(matMul(F, filter.P), transpose(F)), processQ(filter, dt));
  return { ...filter, x, P: symmetrize(predicted) };
}

function gateFor(dim: number, gate: NisGate): number {
  if (typeof gate === "number") {
    if (!Number.isFinite(gate) || gate <= 0) throw new Error("NIS gate must be positive");
    return gate;
  }
  if (dim < 1 || dim > 3) throw new Error("measurement dimension is out of range");
  return (gate === "chi2-95" ? CHI2_95 : CHI2_99)[dim]!;
}

function diagonalR(variance: number | number[], dim: number): Matrix {
  const values = typeof variance === "number" ? Array.from({ length: dim }, () => variance) : variance;
  if (values.length !== dim) throw new Error("measurement variance length must match the measurement");
  const R = zeros(dim);
  for (let i = 0; i < dim; i++) R[i]![i] = positive(values[i]!, "measurement variance");
  return R;
}

function correct(filter: VehicleFilter, H: Matrix, z: Vector, R: Matrix, kind: string, wrap: boolean): UpdateOutcome {
  const predicted = matVec(H, filter.x);
  const y = z.map((value, i) => {
    const innovation = finite(value, "measurement") - predicted[i]!;
    return wrap ? wrapAngle(innovation) : innovation;
  });
  const S = add(matMul(matMul(H, filter.P), transpose(H)), R);
  const nis = mahalanobis(y, S);
  const gate = gateFor(z.length, filter.nisGate);
  const PHt = matMul(filter.P, transpose(H));
  const Sinv = zeros(z.length);
  for (let col = 0; col < z.length; col++) {
    const solved = solve(S, identity(z.length)[col]!);
    for (let row = 0; row < z.length; row++) Sinv[row]![col] = solved[row]!;
  }
  const K = matMul(PHt, Sinv);
  if (!(nis >= 0) || nis > gate) {
    return {
      filter: { ...filter, lastNis: nis, rejectedUpdates: filter.rejectedUpdates + 1 },
      accepted: false,
      nis,
      gate,
      gain: K,
    };
  }
  const x = filter.x.map((value, i) => value + K[i]!.reduce((sum, gain, k) => sum + gain * y[k]!, 0));
  if (filter.heading) x[x.length - 1] = wrapAngle(x[x.length - 1]!);
  const IKH = add(identity(filter.x.length), scale(matMul(K, H), -1));
  const joseph = add(matMul(matMul(IKH, filter.P), transpose(IKH)), matMul(matMul(K, R), transpose(K)));
  return {
    filter: {
      ...filter,
      x,
      P: symmetrize(joseph),
      lastGain: K,
      lastNis: nis,
      lastMeasurement: kind,
      acceptedUpdates: filter.acceptedUpdates + 1,
    },
    accepted: true,
    nis,
    gate,
    gain: K,
  };
}

function selector(n: number, indices: number[]): Matrix {
  return indices.map((index) => {
    const row = Array.from({ length: n }, () => 0);
    row[index] = 1;
    return row;
  });
}

export function updateGnss(filter: VehicleFilter, position: number[], variance: number | number[]): UpdateOutcome {
  if (position.length !== filter.axes) throw new Error("GNSS position length must match axes");
  const H = selector(filter.x.length, Array.from({ length: filter.axes }, (_, i) => i));
  return correct(filter, H, position, diagonalR(variance, filter.axes), "gnss", false);
}

export function updateVelocity(filter: VehicleFilter, velocity: number[], variance: number | number[], source: VelocitySource): UpdateOutcome {
  if (velocity.length !== filter.axes) throw new Error("velocity length must match axes");
  const H = selector(filter.x.length, Array.from({ length: filter.axes }, (_, i) => filter.axes + i));
  return correct(filter, H, velocity, diagonalR(variance, filter.axes), `velocity:${source}`, false);
}

/** Downward sonar or rangefinder, metres up in the navigation frame. 3D filters only. */
export function updateAltitude(filter: VehicleFilter, altitudeM: number, variance: number): UpdateOutcome {
  if (filter.axes !== 3) throw new Error("altitude updates require a 3D filter");
  return correct(filter, selector(filter.x.length, [2]), [altitudeM], diagonalR(variance, 1), "altitude", false);
}

export function updateHeading(filter: VehicleFilter, headingRad: number, variance: number): UpdateOutcome {
  if (!filter.heading) throw new Error("heading updates require a heading state");
  return correct(filter, selector(filter.x.length, [filter.x.length - 1]), [headingRad], diagonalR(variance, 1), "heading", true);
}

/**
 * Scalar airspeed along the current heading, m/s.
 * The row of H is the heading's cosine and sine, so the update stays linear
 * given that heading. Pass headingRad when the filter does not carry one.
 */
export function updateAirspeed(filter: VehicleFilter, speedMs: number, variance: number, headingRad?: number): UpdateOutcome {
  const heading = headingRad ?? (filter.heading ? filter.x[filter.x.length - 1]! : undefined);
  if (heading === undefined) throw new Error("airspeed needs a heading");
  const row = Array.from({ length: filter.x.length }, () => 0);
  row[filter.axes] = Math.cos(heading);
  row[filter.axes + 1] = Math.sin(heading);
  return correct(filter, [row], [speedMs], diagonalR(variance, 1), "velocity:airspeed", false);
}

function ellipseOf(block: Matrix, scaleBy: number): Ellipse {
  const a = block[0]![0]!;
  const b = block[0]![1]!;
  const c = block[1]![1]!;
  const trace = a + c;
  const det = a * c - b * b;
  const disc = Math.sqrt(Math.max(0, (trace * trace) / 4 - det));
  const major = trace / 2 + disc;
  const minor = trace / 2 - disc;
  const angle = Math.abs(b) < 1e-15 && a >= c ? 0 : 0.5 * Math.atan2(2 * b, a - c);
  return {
    majorM: Math.sqrt(Math.max(0, major)) * scaleBy,
    minorM: Math.sqrt(Math.max(0, minor)) * scaleBy,
    angleRad: angle,
  };
}

export function navHealth(filter: VehicleFilter): NavHealth {
  const block = filter.P.slice(0, filter.axes).map((row) => row.slice(0, filter.axes));
  const eigen = eigenSymmetric(block);
  const lambdaMax = Math.max(...eigen.values.map((value) => Math.max(0, value)));
  const chi = CHI2_95[filter.axes]!;
  const sigma95M = Math.sqrt(lambdaMax * chi);
  const horizontal = [
    [block[0]![0]!, block[0]![1]!],
    [block[1]![0]!, block[1]![1]!],
  ];
  const horizontalScale = Math.sqrt(CHI2_95[2]!);
  const verticalSigma95M = filter.axes === 3 ? Math.sqrt(CHI2_95[1]! * Math.max(0, block[2]![2]!)) : 0;
  return {
    sigma95M,
    navState: sigma95M >= filter.degradedSigma95M ? "degraded" : "nominal",
    degraded: sigma95M >= filter.degradedSigma95M,
    positionCovariance: cloneMatrix(block),
    ellipse1: ellipseOf(horizontal, 1),
    ellipse95: ellipseOf(horizontal, horizontalScale),
    verticalSigma95M,
  };
}

export function snapshotFilter(filter: VehicleFilter): FilterSnapshot {
  const health = navHealth(filter);
  return {
    axes: filter.axes,
    heading: filter.heading,
    x: filter.x.slice(),
    P: cloneMatrix(filter.P),
    processNoise: filter.processNoise.slice(),
    headingProcessNoise: filter.headingProcessNoise,
    degradedSigma95M: filter.degradedSigma95M,
    nisGate: filter.nisGate,
    lastGain: filter.lastGain ? cloneMatrix(filter.lastGain) : null,
    lastNis: filter.lastNis,
    lastMeasurement: filter.lastMeasurement,
    rejectedUpdates: filter.rejectedUpdates,
    acceptedUpdates: filter.acceptedUpdates,
    sigma95M: health.sigma95M,
    navState: health.navState,
    positionCovariance: health.positionCovariance,
    ellipse1: health.ellipse1,
    ellipse95: health.ellipse95,
    verticalSigma95M: health.verticalSigma95M,
  };
}

export function restoreFilter(snapshot: FilterSnapshot): VehicleFilter {
  const n = stateLength(snapshot.axes, snapshot.heading);
  if (snapshot.x.length !== n || snapshot.P.length !== n || snapshot.processNoise.length !== snapshot.axes) {
    throw new Error("invalid navigation snapshot");
  }
  for (const row of snapshot.P) {
    if (row.length !== n || row.some((value) => !Number.isFinite(value))) throw new Error("invalid navigation snapshot");
  }
  if (snapshot.x.some((value) => !Number.isFinite(value))) throw new Error("invalid navigation snapshot");
  return {
    axes: snapshot.axes,
    heading: snapshot.heading,
    x: snapshot.x.slice(),
    P: cloneMatrix(snapshot.P),
    processNoise: snapshot.processNoise.slice(),
    headingProcessNoise: snapshot.headingProcessNoise,
    degradedSigma95M: snapshot.degradedSigma95M,
    nisGate: snapshot.nisGate,
    lastGain: snapshot.lastGain ? cloneMatrix(snapshot.lastGain) : null,
    lastNis: snapshot.lastNis,
    lastMeasurement: snapshot.lastMeasurement,
    rejectedUpdates: snapshot.rejectedUpdates,
    acceptedUpdates: snapshot.acceptedUpdates,
  };
}

/** Clearance and lost-link standoff grown by the 95% position error. */
export function navigationMargins(sigma95M: number, base: { clearanceM?: number; holdMarginM?: number } = {}): { positionSigma95M: number; clearanceM: number; holdMarginM: number } {
  if (!Number.isFinite(sigma95M) || sigma95M < 0) throw new Error("sigma95 must be a non-negative finite number");
  const clearance = base.clearanceM ?? 0;
  const hold = base.holdMarginM ?? 0;
  if (!Number.isFinite(clearance) || clearance < 0 || !Number.isFinite(hold) || hold < 0) throw new Error("base margins must be non-negative");
  return { positionSigma95M: sigma95M, clearanceM: clearance + sigma95M, holdMarginM: hold + sigma95M };
}
