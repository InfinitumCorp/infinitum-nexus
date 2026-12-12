/**
 * Ultrasonic / sonar rangefinder.
 * Multi-beam frames, median and jump filtering, near-field obstacles, and
 * advisory avoidance labels. Advisories are not vehicle commands and do not
 * grant operator approval.
 */
import { directionFromAzEl, finiteNumber, parseDatum, parsePose, scale, transformPoint, type LocalDatum, type Pose, type Vec3 } from "./math.ts";

export const MAX_SONAR_BEAMS = 16;
export const SONAR_MIN_RANGE_M = 0.05;

export type SonarKind = "ultrasonic" | "generic";
export type FlightPhase = "cruise" | "low-altitude" | "landing" | "close-quarters";
export type AvoidanceRecommendation = "clear" | "hold" | "abort-landing";

export interface SonarBeam {
  id: string;
  azimuthRad: number;
  elevationRad: number;
  rangeM: number;
  maxRangeM: number;
}

export interface SonarFrame {
  kind: SonarKind;
  sensorId: string;
  timestampMs: number;
  pose: Pose;
  datum: LocalDatum | null;
  beams: SonarBeam[];
}

export interface Obstacle {
  vehicle: string;
  sensorId: string;
  beamId: string;
  rangeM: number;
  position: Vec3;
  class: "near-field" | "landing" | "close-quarters";
}

export interface AvoidanceAdvisory {
  controlAuthority: false;
  engagement: "none";
  /** This hook never grants approval and never tasks a vehicle. */
  needsApproval: true;
  operatorApprovalRequired: true;
  advisoryOnly: true;
  phase: FlightPhase;
  recommendation: AvoidanceRecommendation;
  obstacles: Obstacle[];
  reason: string;
}

const PHASES: FlightPhase[] = ["cruise", "low-altitude", "landing", "close-quarters"];
const KINDS: SonarKind[] = ["ultrasonic", "generic"];

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${name}`);
  return value as Record<string, unknown>;
}

function exact(raw: Record<string, unknown>, fields: string[]) {
  if (Object.keys(raw).some((key) => !fields.includes(key))) throw new Error("Unknown sonar field");
}

export function decodeSonar(value: unknown): SonarFrame {
  const raw = object(value, "sonar frame");
  exact(raw, ["kind", "sensorId", "timestampMs", "pose", "datum", "beams"]);
  if (typeof raw.kind !== "string" || !KINDS.includes(raw.kind as SonarKind)) throw new Error("Unknown sonar kind");
  if (typeof raw.sensorId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw.sensorId)) throw new Error("Invalid sonar sensor id");
  const timestampMs = finiteNumber(raw.timestampMs, "timestampMs");
  if (!Number.isInteger(timestampMs) || timestampMs < 0 || timestampMs > 1e15) throw new Error("Invalid sonar timestamp");
  if (!Array.isArray(raw.beams) || raw.beams.length < 1 || raw.beams.length > MAX_SONAR_BEAMS) throw new Error("Sonar beam count is out of range");
  const beams: SonarBeam[] = raw.beams.map((item) => {
    const beam = object(item, "beam");
    exact(beam, ["id", "azimuthDeg", "elevationDeg", "rangeM", "maxRangeM"]);
    if (typeof beam.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(beam.id)) throw new Error("Invalid sonar beam id");
    const rangeM = finiteNumber(beam.rangeM, "rangeM");
    const maxRangeM = finiteNumber(beam.maxRangeM, "maxRangeM");
    if (maxRangeM <= SONAR_MIN_RANGE_M || maxRangeM > 30) throw new Error("Sonar max range is out of range");
    if (rangeM < 0 || rangeM > maxRangeM + 1e-6) throw new Error("Sonar range is outside the beam");
    return {
      id: beam.id,
      azimuthRad: finiteNumber(beam.azimuthDeg, "azimuthDeg") * Math.PI / 180,
      elevationRad: finiteNumber(beam.elevationDeg, "elevationDeg") * Math.PI / 180,
      rangeM,
      maxRangeM,
    };
  });
  return { kind: raw.kind as SonarKind, sensorId: raw.sensorId, timestampMs, pose: parsePose(raw.pose), datum: parseDatum(raw.datum), beams };
}

export function isFlightPhase(value: unknown): value is FlightPhase {
  return typeof value === "string" && PHASES.includes(value as FlightPhase);
}

export interface RangeFilterConfig {
  minRangeM: number;
  maxJumpM: number;
  window: number;
}

export class SonarFilter {
  private readonly history = new Map<string, number[]>();
  private readonly cfg: RangeFilterConfig;
  constructor(cfg: RangeFilterConfig = { minRangeM: SONAR_MIN_RANGE_M, maxJumpM: 0.8, window: 5 }) {
    this.cfg = cfg;
  }

  static fromHistory(history: Record<string, number[]>, cfg?: RangeFilterConfig): SonarFilter {
    const filter = new SonarFilter(cfg);
    for (const [id, ranges] of Object.entries(history)) {
      if (!Array.isArray(ranges) || ranges.some((range) => typeof range !== "number" || !Number.isFinite(range))) throw new Error("Invalid sonar history");
      filter.history.set(id, ranges.slice(-filter.cfg.window));
    }
    return filter;
  }

  snapshot(): Record<string, number[]> {
    return Object.fromEntries([...this.history].map(([id, ranges]) => [id, [...ranges]]));
  }

  apply(frame: SonarFrame): SonarFrame {
    const beams: SonarBeam[] = [];
    for (const beam of frame.beams) {
      if (beam.rangeM < this.cfg.minRangeM || beam.rangeM > beam.maxRangeM) continue;
      const prior = this.history.get(beam.id) ?? [];
      if (prior.length >= 3) {
        const sorted = [...prior].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)]!;
        if (Math.abs(beam.rangeM - median) > this.cfg.maxJumpM) continue;
      }
      const next = [...prior, beam.rangeM].slice(-this.cfg.window);
      this.history.set(beam.id, next);
      const sorted = [...next].sort((a, b) => a - b);
      beams.push({ ...beam, rangeM: sorted[Math.floor(sorted.length / 2)]! });
    }
    return { ...frame, beams };
  }
}

function downward(beam: SonarBeam): boolean {
  return beam.elevationRad < -Math.PI / 3;
}

function horizontal(beam: SonarBeam): boolean {
  return Math.abs(beam.elevationRad) < Math.PI / 6;
}

export function beamEnd(pose: Pose, beam: SonarBeam): Vec3 {
  return transformPoint(pose, scale(directionFromAzEl(beam.azimuthRad, beam.elevationRad), beam.rangeM));
}

export function detectObstacles(vehicle: string, frame: SonarFrame, thresholds: { nearFieldM: number; landingClearanceM: number; closeQuartersM: number } = { nearFieldM: 2, landingClearanceM: 0.8, closeQuartersM: 1.5 }): Obstacle[] {
  const obstacles: Obstacle[] = [];
  for (const beam of frame.beams) {
    const hit = beam.rangeM < beam.maxRangeM * 0.98;
    if (!hit) continue;
    let klass: Obstacle["class"] | null = null;
    if (downward(beam) && beam.rangeM < thresholds.landingClearanceM) klass = "landing";
    else if (horizontal(beam) && beam.rangeM < thresholds.closeQuartersM) klass = "close-quarters";
    else if (beam.rangeM < thresholds.nearFieldM) klass = "near-field";
    if (!klass) continue;
    obstacles.push({ vehicle, sensorId: frame.sensorId, beamId: beam.id, rangeM: beam.rangeM, position: beamEnd(frame.pose, beam), class: klass });
  }
  return obstacles;
}

/**
 * Advisory only. `abort-landing` and `hold` are labels for an operator or for
 * the existing autonomy interlock. This function does not command, arm, or approve.
 */
export function avoidanceHook(vehicle: string, phase: FlightPhase, frame: SonarFrame): AvoidanceAdvisory {
  const obstacles = detectObstacles(vehicle, frame);
  const landing = obstacles.some((item) => item.class === "landing");
  const close = obstacles.some((item) => item.class === "close-quarters" || item.class === "near-field");
  const down = frame.beams.some(downward);
  let recommendation: AvoidanceRecommendation = "clear";
  let reason = "No near-field return inside the clearance gate.";
  if ((phase === "landing" || phase === "low-altitude") && !down) {
    recommendation = "hold";
    reason = "Landing phase has no downward range. Operator approval remains required before any flight action.";
  } else if ((phase === "landing" || phase === "low-altitude") && landing) {
    recommendation = "abort-landing";
    reason = "Downward clearance is inside the landing gate. Operator approval remains required before any flight action.";
  } else if ((phase === "close-quarters" || phase === "low-altitude") && close) {
    recommendation = "hold";
    reason = "A horizontal or near-field return is inside the close-quarters gate. Operator approval remains required before any flight action.";
  }
  return {
    controlAuthority: false,
    engagement: "none",
    needsApproval: true,
    operatorApprovalRequired: true,
    advisoryOnly: true,
    phase,
    recommendation,
    obstacles,
    reason,
  };
}
