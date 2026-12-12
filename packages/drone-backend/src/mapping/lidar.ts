/**
 * 3D LiDAR frame normalization.
 * Livox, Ouster and Velodyne names are frame layouts (cartesian millimetres,
 * range millimetres plus beam altitude, spherical range). No vendor SDK is imported.
 */
import { directionFromAzEl, finiteNumber, norm, parseDatum, parsePose, scale, type LocalDatum, type Pose, type Vec3 } from "./math.ts";

export const MAX_LIDAR_POINTS = 1024;
export const LIDAR_MIN_RANGE_M = 0.3;
export const LIDAR_MAX_RANGE_M = 40;

export type LidarModel = "generic" | "velodyne" | "ouster" | "livox";

export interface LidarPoint {
  position: Vec3;
  intensity: number | null;
  /** Livox-style offset from the frame start, microseconds. */
  offsetUs: number | null;
}

export interface LidarFrame {
  model: LidarModel;
  sensorId: string;
  timestampMs: number;
  pose: Pose;
  datum: LocalDatum | null;
  points: LidarPoint[];
}

const MODELS: LidarModel[] = ["generic", "velodyne", "ouster", "livox"];

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${name}`);
  return value as Record<string, unknown>;
}

function exact(raw: Record<string, unknown>, fields: string[]) {
  if (Object.keys(raw).some((key) => !fields.includes(key))) throw new Error("Unknown LiDAR field");
}

function sensorId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) throw new Error("Invalid LiDAR sensor id");
  return value;
}

function timestamp(value: unknown): number {
  const time = finiteNumber(value, "timestampMs");
  if (!Number.isInteger(time) || time < 0 || time > 1e15) throw new Error("Invalid LiDAR timestamp");
  return time;
}

function optionalIntensity(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const intensity = finiteNumber(value, "intensity");
  if (intensity < 0 || intensity > 255) throw new Error("Intensity is out of range");
  return intensity;
}

function keep(point: Vec3): boolean {
  const range = norm(point);
  return range >= LIDAR_MIN_RANGE_M && range <= LIDAR_MAX_RANGE_M;
}

function header(raw: Record<string, unknown>, model: LidarModel): Omit<LidarFrame, "points"> {
  return { model, sensorId: sensorId(raw.sensorId), timestampMs: timestamp(raw.timestampMs), pose: parsePose(raw.pose), datum: parseDatum(raw.datum) };
}

function generic(raw: Record<string, unknown>): LidarFrame {
  exact(raw, ["model", "sensorId", "timestampMs", "pose", "datum", "points"]);
  if (!Array.isArray(raw.points) || raw.points.length < 1 || raw.points.length > MAX_LIDAR_POINTS) throw new Error("LiDAR point count is out of range");
  const points: LidarPoint[] = [];
  for (const item of raw.points) {
    if (!Array.isArray(item) || item.length !== 3) throw new Error("Generic LiDAR points are [x, y, z] metres");
    const position = { x: finiteNumber(item[0], "x"), y: finiteNumber(item[1], "y"), z: finiteNumber(item[2], "z") };
    if (keep(position)) points.push({ position, intensity: null, offsetUs: null });
  }
  if (!points.length) throw new Error("No LiDAR points inside the range gate");
  return { ...header(raw, "generic"), points };
}

function velodyne(raw: Record<string, unknown>): LidarFrame {
  exact(raw, ["model", "sensorId", "timestampMs", "pose", "datum", "returns"]);
  if (!Array.isArray(raw.returns) || raw.returns.length < 1 || raw.returns.length > MAX_LIDAR_POINTS) throw new Error("LiDAR return count is out of range");
  const points: LidarPoint[] = [];
  for (const item of raw.returns) {
    const sample = object(item, "return");
    exact(sample, ["azimuthDeg", "elevationDeg", "rangeM", "intensity"]);
    const azimuth = finiteNumber(sample.azimuthDeg, "azimuthDeg") * Math.PI / 180;
    const elevation = finiteNumber(sample.elevationDeg, "elevationDeg") * Math.PI / 180;
    const range = finiteNumber(sample.rangeM, "rangeM");
    if (range < LIDAR_MIN_RANGE_M || range > LIDAR_MAX_RANGE_M) continue;
    points.push({ position: scale(directionFromAzEl(azimuth, elevation), range), intensity: optionalIntensity(sample.intensity), offsetUs: null });
  }
  if (!points.length) throw new Error("No LiDAR returns inside the range gate");
  return { ...header(raw, "velodyne"), points };
}

function ouster(raw: Record<string, unknown>): LidarFrame {
  exact(raw, ["model", "sensorId", "timestampMs", "pose", "datum", "beamAltitudeDeg", "returns"]);
  if (!Array.isArray(raw.beamAltitudeDeg) || raw.beamAltitudeDeg.length < 1 || raw.beamAltitudeDeg.length > 128) throw new Error("Invalid Ouster beam altitudes");
  const altitudes = raw.beamAltitudeDeg.map((value) => finiteNumber(value, "beamAltitudeDeg"));
  if (!Array.isArray(raw.returns) || raw.returns.length < 1 || raw.returns.length > MAX_LIDAR_POINTS) throw new Error("LiDAR return count is out of range");
  const points: LidarPoint[] = [];
  for (const item of raw.returns) {
    const sample = object(item, "return");
    exact(sample, ["ring", "azimuthDeg", "rangeMm", "intensity"]);
    const ring = finiteNumber(sample.ring, "ring");
    if (!Number.isInteger(ring) || ring < 0 || ring >= altitudes.length) throw new Error("Ouster ring is outside the beam table");
    const range = finiteNumber(sample.rangeMm, "rangeMm") / 1000;
    if (range < LIDAR_MIN_RANGE_M || range > LIDAR_MAX_RANGE_M) continue;
    const azimuth = finiteNumber(sample.azimuthDeg, "azimuthDeg") * Math.PI / 180;
    const elevation = altitudes[ring]! * Math.PI / 180;
    points.push({ position: scale(directionFromAzEl(azimuth, elevation), range), intensity: optionalIntensity(sample.intensity), offsetUs: null });
  }
  if (!points.length) throw new Error("No LiDAR returns inside the range gate");
  return { ...header(raw, "ouster"), points };
}

function livox(raw: Record<string, unknown>): LidarFrame {
  exact(raw, ["model", "sensorId", "timestampMs", "pose", "datum", "points"]);
  if (!Array.isArray(raw.points) || raw.points.length < 1 || raw.points.length > MAX_LIDAR_POINTS) throw new Error("LiDAR point count is out of range");
  const points: LidarPoint[] = [];
  for (const item of raw.points) {
    const sample = object(item, "point");
    exact(sample, ["xMm", "yMm", "zMm", "reflectivity", "offsetUs"]);
    const position = {
      x: finiteNumber(sample.xMm, "xMm") / 1000,
      y: finiteNumber(sample.yMm, "yMm") / 1000,
      z: finiteNumber(sample.zMm, "zMm") / 1000,
    };
    const offset = finiteNumber(sample.offsetUs, "offsetUs");
    if (offset < 0 || offset > 1e8) throw new Error("Livox offset is out of range");
    if (!keep(position)) continue;
    points.push({ position, intensity: optionalIntensity(sample.reflectivity), offsetUs: offset });
  }
  if (!points.length) throw new Error("No LiDAR points inside the range gate");
  return { ...header(raw, "livox"), points };
}

export function decodeLidar(value: unknown): LidarFrame {
  const raw = object(value, "LiDAR frame");
  const model = raw.model;
  if (typeof model !== "string" || !MODELS.includes(model as LidarModel)) throw new Error("Unknown LiDAR model");
  if (model === "generic") return generic(raw);
  if (model === "velodyne") return velodyne(raw);
  if (model === "ouster") return ouster(raw);
  return livox(raw);
}
