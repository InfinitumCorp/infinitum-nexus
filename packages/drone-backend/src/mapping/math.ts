/** Local-frame geometry for occupancy mapping. Independent of any vendor SDK. */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Body/sensor pose in the shared local frame. +x east, +y north, +z up. Angles are radians, ZYX. */
export interface Pose {
  position: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
}

/** WGS84 origin of the local east-north-up frame. Required before a geographic feed is built. */
export interface LocalDatum {
  originLat: number;
  originLon: number;
  originAltM: number;
}

export const IDENTITY_POSE: Pose = { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };

export function vec(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function finiteNumber(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid ${name}`);
  return value;
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale(a: Vec3, k: number): Vec3 {
  return { x: a.x * k, y: a.y * k, z: a.z * k };
}

export function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

export function norm(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

export function dist(a: Vec3, b: Vec3): number {
  return norm(sub(a, b));
}

export function yprToMatrix(yaw: number, pitch: number, roll: number): number[][] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  return [
    [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
    [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
    [-sp, cp * sr, cp * cr],
  ];
}

export function matrixToYpr(R: number[][]): { yaw: number; pitch: number; roll: number } {
  const pitch = Math.asin(Math.max(-1, Math.min(1, -R[2]![0]!)));
  const yaw = Math.atan2(R[1]![0]!, R[0]![0]!);
  const roll = Math.atan2(R[2]![1]!, R[2]![2]!);
  return { yaw, pitch, roll };
}

export function mulMatVec(R: number[][], p: Vec3): Vec3 {
  return {
    x: R[0]![0]! * p.x + R[0]![1]! * p.y + R[0]![2]! * p.z,
    y: R[1]![0]! * p.x + R[1]![1]! * p.y + R[1]![2]! * p.z,
    z: R[2]![0]! * p.x + R[2]![1]! * p.y + R[2]![2]! * p.z,
  };
}

export function mulMat(A: number[][], B: number[][]): number[][] {
  const out = [ [0, 0, 0], [0, 0, 0], [0, 0, 0] ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r]![c] = A[r]![0]! * B[0]![c]! + A[r]![1]! * B[1]![c]! + A[r]![2]! * B[2]![c]!;
    }
  }
  return out;
}

export function det3(R: number[][]): number {
  return R[0]![0]! * (R[1]![1]! * R[2]![2]! - R[1]![2]! * R[2]![1]!)
    - R[0]![1]! * (R[1]![0]! * R[2]![2]! - R[1]![2]! * R[2]![0]!)
    + R[0]![2]! * (R[1]![0]! * R[2]![1]! - R[1]![1]! * R[2]![0]!);
}

export function transformPoint(pose: Pose, p: Vec3): Vec3 {
  return add(mulMatVec(yprToMatrix(pose.yaw, pose.pitch, pose.roll), p), pose.position);
}

export function directionFromAzEl(azimuthRad: number, elevationRad: number): Vec3 {
  const c = Math.cos(elevationRad);
  return { x: c * Math.cos(azimuthRad), y: c * Math.sin(azimuthRad), z: Math.sin(elevationRad) };
}

/** Metres per degree. Matches the equirectangular constants used by ODIN command-core `project`. */
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LON = 111320;

export function localToGeodetic(datum: LocalDatum, p: Vec3): { lat: number; lon: number; altM: number } {
  const lat = datum.originLat + p.y / M_PER_DEG_LAT;
  const lon = datum.originLon + p.x / (M_PER_DEG_LON * Math.cos((datum.originLat * Math.PI) / 180));
  return { lat, lon, altM: datum.originAltM + p.z };
}

export function sameDatum(a: LocalDatum, b: LocalDatum): boolean {
  return Math.abs(a.originLat - b.originLat) < 1e-8
    && Math.abs(a.originLon - b.originLon) < 1e-8
    && Math.abs(a.originAltM - b.originAltM) < 1e-4;
}

export function parseDatum(value: unknown): LocalDatum | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid datum");
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !["originLat", "originLon", "originAltM"].includes(key))) throw new Error("Unknown datum field");
  const originLat = finiteNumber(raw.originLat, "originLat");
  const originLon = finiteNumber(raw.originLon, "originLon");
  const originAltM = finiteNumber(raw.originAltM, "originAltM");
  if (originLat < -90 || originLat > 90 || originLon < -180 || originLon > 180) throw new Error("Datum origin is not a WGS84 position");
  if (Math.abs(originAltM) > 20000) throw new Error("Datum altitude is out of range");
  return { originLat, originLon, originAltM };
}

export function parsePose(value: unknown): Pose {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid pose");
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !["x", "y", "z", "yaw", "pitch", "roll"].includes(key))) throw new Error("Unknown pose field");
  const position = { x: finiteNumber(raw.x, "pose.x"), y: finiteNumber(raw.y, "pose.y"), z: finiteNumber(raw.z, "pose.z") };
  const yaw = finiteNumber(raw.yaw, "pose.yaw");
  const pitch = finiteNumber(raw.pitch, "pose.pitch");
  const roll = finiteNumber(raw.roll, "pose.roll");
  for (const angle of [yaw, pitch, roll]) {
    if (Math.abs(angle) > Math.PI * 2 + 1e-6) throw new Error("Pose angle is out of range");
  }
  if (Math.hypot(position.x, position.y, position.z) > 5000) throw new Error("Pose is outside the local mapping volume");
  return { position, yaw, pitch, roll };
}

export function flattenPose(pose: Pose): { x: number; y: number; z: number; yaw: number; pitch: number; roll: number } {
  return { x: pose.position.x, y: pose.position.y, z: pose.position.z, yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll };
}
