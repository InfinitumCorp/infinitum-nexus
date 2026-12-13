/**
 * ORBIS confined-space reconnaissance.
 *
 * Indoor pose is estimated in a local east-north-up frame. GNSS is not applied:
 * the filter coasts from the last pose and may correct with an ICP velocity.
 * A short clearance becomes a hold advisory. Nothing here tasks the vehicle,
 * collects signals, or approves a flight.
 *
 * Geographic ODIN ExternalReport and ARGUS observation records are emitted only
 * when the operator supplies an entrance datum. Without one, the survey stays
 * in local metres. Obstacle contacts stay at the drone-backend confidence cap.
 * `transport` is `none`.
 */
import { createVehicleFilter, navHealth, predict, snapshotFilter, updateVelocity, type FilterSnapshot } from "@infinitum/nav";
import { OccupancyMap } from "./octree.ts";
import { publishPerception, type ArgusObservation, type LocalArgusDetection, type OdinExternalReport, type PoseNav } from "./publish.ts";
import type { AvoidanceAdvisory } from "./sonar.ts";
import { finiteNumber, type LocalDatum, type Pose, type Vec3 } from "./math.ts";

export const CONFINED_SCHEMA = "infinitum.orbis.confined.v1";
const HOLD_CLEARANCE_M = 0.4;
const MAX_CLEARANCE_M = 40;
const MAX_VELOCITY_DT_S = 30;

const TASKS = ["map_interior", "structure_scan"] as const;
export type ConfinedTask = (typeof TASKS)[number];

/** Named in the hardware profile and refused here. This package does not collect signals. */
const REFUSED = ["signal_sniff", "arm", "target", "engage", "jam", "launch", "navigate"] as const;

export interface ConfinedSurvey {
  schema: typeof CONFINED_SCHEMA;
  product: "orbis";
  vehicle: string;
  task: ConfinedTask;
  operatorId: string;
  approved: true;
  gnss: "denied";
  controlAuthority: false;
  senderVerified: false;
  operatorApprovalRequired: true;
  advisoryOnly: true;
  engagement: "none";
  recommendation: "clear" | "hold";
  clearanceM: number;
  pose: Vec3;
  nav: PoseNav & { lastMeasurement: string | null };
  /** Empty unless an entrance datum was supplied. */
  odin: { reports: OdinExternalReport[] };
  argus: { observations: ArgusObservation[] };
  localArgus: { detections: LocalArgusDetection[] };
  transport: "none";
  reason: string;
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${name}`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, fields: readonly string[], name: string): void {
  for (const key of Object.keys(value)) if (!fields.includes(key)) throw new Error(`Unknown ${name} field ${key}`);
}

function poseOf(value: unknown): Pose {
  const raw = object(value, "pose");
  exact(raw, ["x", "y", "z", "yaw", "pitch", "roll"], "pose");
  return {
    position: { x: finiteNumber(raw.x, "pose.x"), y: finiteNumber(raw.y, "pose.y"), z: finiteNumber(raw.z, "pose.z") },
    yaw: finiteNumber(raw.yaw, "pose.yaw"),
    pitch: finiteNumber(raw.pitch, "pose.pitch"),
    roll: finiteNumber(raw.roll, "pose.roll"),
  };
}

function datumOf(value: unknown): LocalDatum {
  const raw = object(value, "datum");
  exact(raw, ["originLat", "originLon", "originAltM"], "datum");
  const originLat = finiteNumber(raw.originLat, "originLat");
  const originLon = finiteNumber(raw.originLon, "originLon");
  const originAltM = finiteNumber(raw.originAltM, "originAltM");
  if (originLat < -90 || originLat > 90 || originLon < -180 || originLon > 180) throw new Error("Entrance datum is not WGS84");
  return { originLat, originLon, originAltM };
}

function operatorId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(value)) throw new Error("Operator approval is required");
  return value;
}

function taskOf(value: unknown): ConfinedTask {
  if (typeof value !== "string") throw new Error("Invalid confined task");
  if ((REFUSED as readonly string[]).includes(value)) throw new Error(`ORBIS confined-space recon does not accept ${value}`);
  if (!(TASKS as readonly string[]).includes(value)) throw new Error("Invalid confined task");
  return value as ConfinedTask;
}

export interface ConfinedInput {
  vehicle: string;
  /** Raw survey object from the archive request. */
  survey: unknown;
}

/**
 * Build one advisory interior survey. GNSS is never applied. A missing operator
 * id, or a refused task such as `signal_sniff`, throws before any report exists.
 */
export function surveyConfined(input: ConfinedInput): ConfinedSurvey {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(input.vehicle)) throw new Error("Invalid vehicle");
  const raw = object(input.survey, "survey");
  const fields = ["task", "operatorId", "timestampMs", "pose", "clearanceM", "sensorId"];
  if ("previous" in raw) fields.push("previous");
  if ("datum" in raw) fields.push("datum");
  exact(raw, fields, "survey");
  const task = taskOf(raw.task);
  const approvedBy = operatorId(raw.operatorId);
  const timestampMs = finiteNumber(raw.timestampMs, "timestampMs");
  if (timestampMs < 0) throw new Error("Invalid timestampMs");
  const pose = poseOf(raw.pose);
  const clearanceM = finiteNumber(raw.clearanceM, "clearanceM");
  if (clearanceM < 0 || clearanceM > MAX_CLEARANCE_M) throw new Error("Invalid clearance");
  if (typeof raw.sensorId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw.sensorId)) throw new Error("Invalid sensor id");
  const sensorId = raw.sensorId;

  let previous: { timestampMs: number; pose: Pose } | null = null;
  if ("previous" in raw && raw.previous !== null) {
    const prior = object(raw.previous, "previous");
    exact(prior, ["timestampMs", "pose"], "previous");
    previous = { timestampMs: finiteNumber(prior.timestampMs, "previous.timestampMs"), pose: poseOf(prior.pose) };
    if (!(timestampMs > previous.timestampMs)) throw new Error("previous sample is not earlier");
  }
  const datum = "datum" in raw && raw.datum !== null ? datumOf(raw.datum) : null;

  let filter = createVehicleFilter({
    axes: 3,
    position: [pose.position.x, pose.position.y, pose.position.z],
    positionVariance: 0.04,
    velocityVariance: 0.25,
    processNoise: 0.2,
    degradedSigma95M: 2,
  });
  if (previous) {
    const dt = (timestampMs - previous.timestampMs) / 1000;
    const dx = pose.position.x - previous.pose.position.x;
    const dy = pose.position.y - previous.pose.position.y;
    const dz = pose.position.z - previous.pose.position.z;
    if (dt <= MAX_VELOCITY_DT_S) {
      const predicted = predict(filter, { dt, odometry: [dx, dy, dz] });
      filter = updateVelocity(predicted, [dx / dt, dy / dt, dz / dt], 0.25, "icp").filter;
    } else {
      filter = predict(filter, { dt: Math.min(dt, 60) });
    }
  } else {
    filter = predict(filter, { dt: 0.05 });
  }
  if (filter.lastMeasurement === "gnss") throw new Error("Confined survey must not apply GNSS");
  const health = navHealth(filter);
  const snap: FilterSnapshot = snapshotFilter(filter);
  const hold = clearanceM < HOLD_CLEARANCE_M || health.degraded;
  const nav: PoseNav & { lastMeasurement: string | null } = {
    sigma95M: health.sigma95M,
    navState: health.navState,
    gnssDenied: true,
    positionCovariance: health.positionCovariance,
    ellipse95: health.ellipse95,
    kalmanGain: snap.lastGain,
    lastMeasurement: snap.lastMeasurement,
  };
  const advisory: AvoidanceAdvisory | null = hold && clearanceM < HOLD_CLEARANCE_M ? {
    controlAuthority: false,
    engagement: "none",
    needsApproval: true,
    operatorApprovalRequired: true,
    advisoryOnly: true,
    phase: "close-quarters",
    recommendation: "hold",
    obstacles: [{
      vehicle: input.vehicle,
      sensorId,
      beamId: "clearance",
      rangeM: clearanceM,
      position: { x: pose.position.x + clearanceM, y: pose.position.y, z: pose.position.z },
      class: "close-quarters",
    }],
    reason: "Confined clearance is inside the hold distance. This is not a vehicle command.",
  } : null;

  let reports: OdinExternalReport[] = [];
  let observations: ArgusObservation[] = [];
  const local: LocalArgusDetection[] = [{
    sensorId,
    t: timestampMs / 1000,
    x: pose.position.x,
    y: pose.position.y,
    label: "vehicle",
  }];
  if (advisory) {
    const obstacle = advisory.obstacles[0]!;
    local.push({ sensorId, t: timestampMs / 1000, x: obstacle.position.x, y: obstacle.position.y, label: "obstacle" });
  }
  if (datum) {
    const published = publishPerception(new OccupancyMap(0.5, 8), [{
      vehicle: input.vehicle,
      pose,
      datum,
      sensorId,
      timestampMs,
      nav,
    }], advisory, new Date(timestampMs).toISOString());
    reports = published.odin.reports;
    observations = published.argus.observations;
  }

  const reason = hold
    ? "Hold. The estimate is advisory and does not move the vehicle."
    : "Clearance is outside the hold distance. The estimate is advisory and does not move the vehicle.";
  return {
    schema: CONFINED_SCHEMA,
    product: "orbis",
    vehicle: input.vehicle,
    task,
    operatorId: approvedBy,
    approved: true,
    gnss: "denied",
    controlAuthority: false,
    senderVerified: false,
    operatorApprovalRequired: true,
    advisoryOnly: true,
    engagement: "none",
    recommendation: hold ? "hold" : "clear",
    clearanceM,
    pose: pose.position,
    nav,
    odin: { reports },
    argus: { observations },
    localArgus: { detections: local },
    transport: "none",
    reason,
  };
}
