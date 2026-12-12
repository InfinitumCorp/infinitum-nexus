/**
 * Turn LiDAR and sonar uploads into one versioned occupancy artifact.
 * The artifact is archival. It does not command a vehicle.
 */
import { createVehicleFilter, predict, restoreFilter, snapshotFilter, updateAltitude, updateVelocity, type FilterSnapshot, type VehicleFilter } from "@infinitum/nav";
import { toPcd, toPly } from "./export.ts";
import { registerScan } from "./icp.ts";
import { decodeLidar } from "./lidar.ts";
import { flattenPose, parsePose, sameDatum, type LocalDatum, type Vec3 } from "./math.ts";
import { OccupancyMap } from "./octree.ts";
import { publishPerception, type PoseNav, type PublishBundle } from "./publish.ts";
import { avoidanceHook, beamEnd, decodeSonar, isFlightPhase, SonarFilter, type AvoidanceAdvisory, type FlightPhase, type SonarBeam } from "./sonar.ts";

const RESOLUTION_M = 0.5;
const DEPTH = 8;
const CLOUD_CAP = 400;

export interface StoredMap {
  schema: 1;
  product: string;
  vehicle: string;
  registrationCommit: string;
  updatedAt: string;
  timestampMs: number;
  source: "authenticated-upload";
  senderVerified: false;
  controlAuthority: false;
  operatorApprovalRequired: true;
  advisoryOnly: true;
  engagement: "none";
  resolutionM: number;
  depth: number;
  pose: { x: number; y: number; z: number; yaw: number; pitch: number; roll: number };
  fitnessM: number | null;
  converged: boolean;
  voxels: Array<[number, number, number, number]>;
  cloud: Array<[number, number, number]>;
  lastLog: string;
  lastKind: "lidar" | "sonar";
  datum: LocalDatum | null;
  advisory: AvoidanceAdvisory | null;
  sonarHistory: Record<string, number[]>;
  sensorId: string;
  edges: number;
  planes: number;
  /** Vehicle-state filter. Null on artifacts written before navigation snapshots. */
  nav: FilterSnapshot | null;
}

export interface UploadContext {
  product: string;
  vehicle: string;
  registrationCommit: string;
  log: string;
  updatedAt: string;
}

function downsample(points: Vec3[], max: number): Array<[number, number, number]> {
  if (points.length <= max) return points.map((point) => [point.x, point.y, point.z]);
  const stride = Math.ceil(points.length / max);
  const out: Array<[number, number, number]> = [];
  for (let i = 0; i < points.length && out.length < max; i += stride) {
    const point = points[i]!;
    out.push([point.x, point.y, point.z]);
  }
  return out;
}

function cloudOf(stored: StoredMap | null): Vec3[] | null {
  if (!stored?.cloud.length) return null;
  return stored.cloud.map(([x, y, z]) => ({ x, y, z }));
}

function mapOf(stored: StoredMap | null): OccupancyMap {
  if (!stored) return new OccupancyMap(RESOLUTION_M, DEPTH);
  if (stored.resolutionM !== RESOLUTION_M || stored.depth !== DEPTH) throw new Error("Stored occupancy resolution is not supported");
  return OccupancyMap.fromVoxels(stored.resolutionM, stored.depth, stored.voxels, stored.vehicle);
}

function datumOf(previous: LocalDatum | null, next: LocalDatum | null): LocalDatum | null {
  if (previous && next && !sameDatum(previous, next)) throw new Error("Datum does not match the stored map");
  return next ?? previous;
}

function seal(advisory: AvoidanceAdvisory | null): AvoidanceAdvisory | null {
  if (!advisory) return null;
  return { ...advisory, controlAuthority: false, engagement: "none", needsApproval: true, operatorApprovalRequired: true, advisoryOnly: true };
}

function freshFilter(product: string, pose: { x: number; y: number; z: number }): VehicleFilter {
  const land = product === "slug";
  return createVehicleFilter({
    axes: land ? 2 : 3,
    heading: false,
    position: land ? [pose.x, pose.y] : [pose.x, pose.y, pose.z],
    positionVariance: 4,
    velocityVariance: 1,
    processNoise: 0.3,
    degradedSigma95M: land ? 20 : 40,
  });
}

function loadFilter(product: string, pose: { x: number; y: number; z: number }, nav: FilterSnapshot | null): VehicleFilter {
  if (!nav) return freshFilter(product, pose);
  return restoreFilter(nav);
}

function motionDt(previous: StoredMap | null, timestampMs: number): number | null {
  if (!previous) return null;
  const dt = (timestampMs - previous.timestampMs) / 1000;
  return dt > 0 && dt <= 30 ? dt : null;
}

/** ICP pose delta as a velocity measurement. A scan that did not converge is not a measurement. */
function applyIcpVelocity(filter: VehicleFilter, previous: { x: number; y: number; z: number }, next: { x: number; y: number; z: number }, dt: number, fitnessM: number | null, converged: boolean): VehicleFilter {
  const predicted = predict(filter, { dt });
  if (!converged) return predicted;
  const velocity = [(next.x - previous.x) / dt, (next.y - previous.y) / dt, (next.z - previous.z) / dt];
  const measured = predicted.axes === 2 ? velocity.slice(0, 2) : velocity;
  const variance = Math.max(fitnessM ?? 0, 0.05) ** 2;
  return updateVelocity(predicted, measured, variance, "icp").filter;
}

function downwardBeam(beams: readonly SonarBeam[]): SonarBeam | null {
  const down = beams.filter((beam) => beam.elevationRad < -1);
  down.sort((a, b) => a.elevationRad - b.elevationRad);
  return down[0] ?? null;
}

function applySonar(filter: VehicleFilter, dt: number | null, beams: readonly SonarBeam[]): VehicleFilter {
  let next = dt ? predict(filter, { dt }) : filter;
  const down = downwardBeam(beams);
  if (!down || next.axes !== 3) return next;
  return updateAltitude(next, down.rangeM, 0.25).filter;
}

function finish(ctx: UploadContext, map: OccupancyMap, pose: ReturnType<typeof flattenPose>, scan: { fitnessM: number | null; converged: boolean; edges: number; planes: number }, cloud: Vec3[], kind: "lidar" | "sonar", datum: LocalDatum | null, advisory: AvoidanceAdvisory | null, history: Record<string, number[]>, sensorId: string, timestampMs: number, nav: FilterSnapshot | null): StoredMap {
  const voxels = map.voxels();
  if (voxels.length > 8192) throw new Error("Occupancy cap exceeded");
  return {
    schema: 1,
    product: ctx.product,
    vehicle: ctx.vehicle,
    registrationCommit: ctx.registrationCommit,
    updatedAt: ctx.updatedAt,
    timestampMs,
    source: "authenticated-upload",
    senderVerified: false,
    controlAuthority: false,
    operatorApprovalRequired: true,
    advisoryOnly: true,
    engagement: "none",
    resolutionM: map.resolutionM,
    depth: map.depth,
    pose,
    fitnessM: scan.fitnessM,
    converged: scan.converged,
    voxels,
    cloud: downsample(cloud, CLOUD_CAP),
    lastLog: ctx.log,
    lastKind: kind,
    datum,
    advisory: seal(advisory),
    sonarHistory: history,
    sensorId,
    edges: scan.edges,
    planes: scan.planes,
    nav,
  };
}

export function integrateLidar(previous: StoredMap | null, frame: unknown, ctx: UploadContext): { stored: StoredMap; occupied: number; fitnessM: number; converged: boolean } {
  const decoded = decodeLidar(frame);
  const map = mapOf(previous);
  const scan = registerScan(cloudOf(previous), decoded.points.map((point) => point.position), decoded.pose);
  for (const point of scan.cloud) map.insertRay(scan.pose.position, point, true, ctx.vehicle);
  const dt = motionDt(previous, decoded.timestampMs);
  const filter = previous && dt
    ? applyIcpVelocity(loadFilter(ctx.product, previous.pose, previous.nav), previous.pose, scan.pose.position, dt, scan.fitnessM, scan.converged)
    : freshFilter(ctx.product, scan.pose.position);
  const stored = finish(ctx, map, flattenPose(scan.pose), scan, scan.cloud, "lidar", datumOf(previous?.datum ?? null, decoded.datum), previous?.advisory ?? null, previous?.sonarHistory ?? {}, decoded.sensorId, decoded.timestampMs, snapshotFilter(filter));
  return { stored, occupied: map.occupied().length, fitnessM: scan.fitnessM, converged: scan.converged };
}

export function integrateSonar(previous: StoredMap | null, frame: unknown, phase: unknown, ctx: UploadContext): { stored: StoredMap; advisory: AvoidanceAdvisory; occupied: number } {
  if (!isFlightPhase(phase)) throw new Error("Unknown flight phase");
  const decoded = decodeSonar(frame);
  const filter = SonarFilter.fromHistory(previous?.sonarHistory ?? {});
  const filtered = filter.apply(decoded);
  if (!filtered.beams.length) throw new Error("No sonar beams survived filtering");
  const advisory = avoidanceHook(ctx.vehicle, phase as FlightPhase, filtered);
  const map = mapOf(previous);
  for (const beam of filtered.beams) {
    const hit = beam.rangeM < beam.maxRangeM * 0.98;
    map.insertRay(decoded.pose.position, beamEnd(decoded.pose, beam), hit, ctx.vehicle);
  }
  const pose = decoded.pose;
  const navFilter = applySonar(loadFilter(ctx.product, pose.position, previous?.nav ?? null), motionDt(previous, decoded.timestampMs), filtered.beams);
  const stored = finish(
    ctx,
    map,
    flattenPose(pose),
    { fitnessM: previous?.fitnessM ?? null, converged: previous?.converged ?? false, edges: previous?.edges ?? 0, planes: previous?.planes ?? 0 },
    cloudOf(previous) ?? [],
    "sonar",
    datumOf(previous?.datum ?? null, decoded.datum),
    advisory,
    filter.snapshot(),
    decoded.sensorId,
    decoded.timestampMs,
    snapshotFilter(navFilter),
  );
  return { stored, advisory, occupied: map.occupied().length };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid occupancy artifact");
  return value as Record<string, unknown>;
}

export function parseStoredMap(text: string): StoredMap {
  const raw = asRecord(JSON.parse(text));
  if (raw.schema !== 1 || raw.engagement !== "none" || raw.controlAuthority !== false) throw new Error("Invalid occupancy artifact");
  if (typeof raw.vehicle !== "string" || !Array.isArray(raw.voxels) || !Array.isArray(raw.cloud)) throw new Error("Invalid occupancy artifact");
  const voxels = raw.voxels as Array<[number, number, number, number]>;
  const map = OccupancyMap.fromVoxels(RESOLUTION_M, DEPTH, voxels, raw.vehicle);
  const pose = parsePose(raw.pose);
  const datum = raw.datum === null ? null : (raw.datum as LocalDatum);
  if (datum !== null) {
    if (typeof datum.originLat !== "number" || typeof datum.originLon !== "number" || typeof datum.originAltM !== "number") throw new Error("Invalid stored datum");
  }
  return finish(
    { product: String(raw.product), vehicle: raw.vehicle, registrationCommit: String(raw.registrationCommit), log: String(raw.lastLog), updatedAt: String(raw.updatedAt) },
    map,
    flattenPose(pose),
    { fitnessM: typeof raw.fitnessM === "number" ? raw.fitnessM : null, converged: raw.converged === true, edges: Number(raw.edges) || 0, planes: Number(raw.planes) || 0 },
    (raw.cloud as Array<[number, number, number]>).map(([x, y, z]) => ({ x, y, z })),
    raw.lastKind === "sonar" ? "sonar" : "lidar",
    datum,
    seal((raw.advisory as AvoidanceAdvisory | null) ?? null),
    (raw.sonarHistory as Record<string, number[]>) ?? {},
    String(raw.sensorId),
    Number(raw.timestampMs),
    parseNav(raw.nav),
  );
}

function parseNav(value: unknown): FilterSnapshot | null {
  if (value == null) return null;
  try {
    const nav = value as FilterSnapshot;
    restoreFilter(nav);
    return nav;
  } catch {
    throw new Error("Invalid occupancy artifact");
  }
}

function poseNav(nav: FilterSnapshot): PoseNav {
  return {
    sigma95M: nav.sigma95M,
    navState: nav.navState,
    gnssDenied: true,
    positionCovariance: nav.positionCovariance,
    ellipse95: nav.ellipse95,
    kalmanGain: nav.lastGain,
  };
}

export function occupancyFromStored(stored: StoredMap): OccupancyMap {
  return mapOf(stored);
}

export function fuseStored(maps: StoredMap[]): OccupancyMap {
  if (!maps.length) throw new Error("No occupancy maps to fuse");
  const fused = new OccupancyMap(RESOLUTION_M, DEPTH);
  for (const stored of maps) fused.absorb(occupancyFromStored(stored), stored.vehicle);
  return fused;
}

export interface MapView {
  controlAuthority: false;
  senderVerified: false;
  operatorApprovalRequired: true;
  advisoryOnly: true;
  engagement: "none";
  format: "json" | "pcd" | "ply";
  vehicle: string | null;
  occupied: number;
  probability?: number;
  observed?: boolean;
  cellOccupied?: boolean;
  text?: string;
  map?: StoredMap;
}

export function renderStored(stored: StoredMap, format: "json" | "pcd" | "ply", at: Vec3 | null): MapView {
  const view = renderOccupancy(occupancyFromStored(stored), stored.vehicle, format, at);
  if (format === "json") view.map = stored;
  return view;
}

export function renderFused(maps: StoredMap[], format: "json" | "pcd" | "ply", at: Vec3 | null): MapView & { vehicles: string[] } {
  const view = renderOccupancy(fuseStored(maps), null, format, at);
  return { ...view, vehicles: maps.map((stored) => stored.vehicle) };
}

function renderOccupancy(map: OccupancyMap, vehicle: string | null, format: "json" | "pcd" | "ply", at: Vec3 | null): MapView {
  const points = map.occupied().map((cell) => cell.center);
  const view: MapView = {
    controlAuthority: false,
    senderVerified: false,
    operatorApprovalRequired: true,
    advisoryOnly: true,
    engagement: "none",
    format,
    vehicle,
    occupied: points.length,
  };
  if (at) {
    view.probability = map.probabilityAt(at);
    view.observed = map.observed(at);
    view.cellOccupied = map.logOddsAt(at) > 0;
  }
  if (format === "pcd") view.text = toPcd(points);
  else if (format === "ply") view.text = toPly(points);
  return view;
}

export function publishStored(maps: StoredMap[], nowIso: string): PublishBundle {
  if (!maps.length) throw new Error("No occupancy maps to publish");
  if (maps.some((stored) => !stored.datum)) throw new Error("A local datum is required before geographic publish");
  const fused = maps.length === 1 ? occupancyFromStored(maps[0]!) : fuseStored(maps);
  const advisory = [...maps].reverse().find((stored) => stored.advisory)?.advisory ?? null;
  return publishPerception(fused, maps.map((stored) => ({
    vehicle: stored.vehicle,
    pose: parsePose(stored.pose),
    datum: stored.datum!,
    sensorId: stored.sensorId,
    timestampMs: stored.timestampMs,
    nav: stored.nav ? poseNav(stored.nav) : null,
  })), advisory, nowIso);
}
