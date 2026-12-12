/**
 * Publish occupancy and obstacle tracks in the shapes ODIN command-core and
 * the ARGUS Observe references already ingest.
 *
 * ODIN `checkReport` accepts ExternalReport and drops unknown fields. A contact
 * at or above command-core DECISION_CONFIDENCE (0.55) can open a decision point
 * once several reports fuse. Obstacle contacts are therefore capped at 0.5 and
 * limited to one per publish, so this feed does not open a decision. Full
 * geometry is a map layer ODIN does not ingest yet.
 *
 * ARGUS `SimulatedDetector` reads lat/lon observations. Obstacles are
 * `raw_class: "unknown"` and `is_potential_threat: false`, so the reference
 * fusion engine does not raise a defense alert. Nothing here approves a course
 * of action or tasks a vehicle.
 */
import type { OccupiedCell, OccupancyMap } from "./octree.ts";
import { localToGeodetic, type LocalDatum, type Pose, type Vec3 } from "./math.ts";
import { selectLandingSite, type LandingAdvisory } from "./landing.ts";
import type { AvoidanceAdvisory } from "./sonar.ts";
import { encodeNavMcap } from "../mcap.ts";

/** Below ODIN command-core DECISION_CONFIDENCE (0.55). */
export const ODIN_CONTACT_CONFIDENCE = 0.5;
export const MAP_LAYER_SCHEMA = "infinitum.drone-backend.map-layer.v1";
const MAX_ARGUS = 32;
const MAX_LAYER = 64;
const MAX_DETAIL = 280;

export interface OdinExternalReport {
  source: string;
  kind: "contact" | "position" | "field-report";
  lat: number;
  lon: number;
  detail: string;
  sourceRef?: string;
  callsign?: string;
  confidence?: number;
  affiliation?: "friendly" | "neutral" | "unknown";
  time?: string;
  /** Dropped by command-core's current gate. Also written into `detail`. */
  positionSigma95M?: number;
  navState?: "nominal" | "degraded";
  gnssDenied?: boolean;
  positionCovariance?: number[][];
  ellipse95?: PositionEllipse;
  kalmanGain?: number[][] | null;
}

export interface ArgusObservation {
  detection_id: string;
  sensor: string;
  timestamp: string;
  lat: number;
  lon: number;
  alt_m: number;
  velocity_mps: number;
  heading_deg: number;
  raw_class: "unknown" | "vehicle";
  confidence: number;
  spectrum_anomaly: false;
  is_potential_threat: false;
}

/** Local detections for the in-repo `@infinitum/argus` FusionEngine (`x` east, `y` north). */
export interface LocalArgusDetection {
  sensorId: string;
  t: number;
  x: number;
  y: number;
  label: "obstacle" | "vehicle";
}

export interface MapLayerCell {
  x: number;
  y: number;
  z: number;
  probability: number;
  lat: number;
  lon: number;
  altM: number;
}

export interface OdinMapLayer {
  schema: typeof MAP_LAYER_SCHEMA;
  layer: "occupancy";
  vehicles: string[];
  resolutionM: number;
  occupied: MapLayerCell[];
  controlAuthority: false;
  operatorApprovalRequired: true;
  engagement: "none";
  advisoryOnly: true;
}

export interface PublishBundle {
  schema: 1;
  controlAuthority: false;
  senderVerified: false;
  operatorApprovalRequired: true;
  advisoryOnly: true;
  engagement: "none";
  needsApproval: true;
  /** This process does not open a socket to ODIN or ARGUS. */
  transport: "none";
  advisory: AvoidanceAdvisory | null;
  odin: { reports: OdinExternalReport[] };
  argus: { observations: ArgusObservation[] };
  localArgus: { detections: LocalArgusDetection[] };
  mapLayer: OdinMapLayer;
  /** Slope advisory. Not a landing command. */
  landing: LandingAdvisory;
  /** Uncompressed MCAP of pose, covariance, and Kalman gain. Null when no vehicle carried a filter. */
  navMcapBase64: string | null;
}

export interface PositionEllipse {
  majorM: number;
  minorM: number;
  angleRad: number;
}

/** Covariance carried on a pose. Unknown to command-core, so the detail string repeats the summary. */
export interface PoseNav {
  sigma95M: number;
  navState: "nominal" | "degraded";
  gnssDenied: boolean;
  positionCovariance: number[][];
  ellipse95: PositionEllipse;
  kalmanGain: number[][] | null;
}

export interface PublishVehicle {
  vehicle: string;
  pose: Pose;
  datum: LocalDatum;
  sensorId: string;
  timestampMs: number;
  nav?: PoseNav | null;
}

function detail(text: string): string {
  return text.length <= MAX_DETAIL ? text : text.slice(0, MAX_DETAIL);
}

function probability(logOdds: number): number {
  return 1 / (1 + Math.exp(-logOdds));
}

function geo(datum: LocalDatum, point: Vec3) {
  const position = localToGeodetic(datum, point);
  if (position.lat < -90 || position.lat > 90 || position.lon < -180 || position.lon > 180) throw new Error("Mapped point is not a WGS84 position");
  return position;
}

export function publishPerception(map: OccupancyMap, vehicles: PublishVehicle[], advisory: AvoidanceAdvisory | null, nowIso: string): PublishBundle {
  if (!vehicles.length) throw new Error("Publish needs at least one vehicle");
  const datum = vehicles[0]!.datum;
  if (vehicles.some((vehicle) => vehicle.datum.originLat !== datum.originLat || vehicle.datum.originLon !== datum.originLon || vehicle.datum.originAltM !== datum.originAltM)) {
    throw new Error("Fused vehicles must share one local datum");
  }
  const occupied = map.occupied().slice(0, MAX_LAYER);
  const primary = vehicles[0]!;
  const trackFromAdvisory = advisory?.obstacles[0]?.position ?? null;
  const trackCell = trackFromAdvisory ? null : map.nearestOccupied(primary.pose.position);
  const trackPoint = trackFromAdvisory ?? trackCell?.center ?? null;
  const reports: OdinExternalReport[] = [];
  for (const vehicle of vehicles) {
    const position = geo(datum, vehicle.pose.position);
    const nav = vehicle.nav ?? null;
    const poseDetail = nav
      ? `pose report gnss=${nav.gnssDenied ? "denied" : "valid"} nav=${nav.navState} sigma95=${nav.sigma95M.toFixed(1)}m ellipse95=${nav.ellipse95.majorM.toFixed(1)}x${nav.ellipse95.minorM.toFixed(1)}m`
      : "pose report";
    reports.push({
      source: "json:drone-lidar",
      kind: "position",
      lat: position.lat,
      lon: position.lon,
      detail: detail(poseDetail),
      callsign: vehicle.vehicle,
      confidence: nav?.navState === "degraded" ? 0.4 : 1,
      affiliation: "friendly",
      time: new Date(vehicle.timestampMs).toISOString(),
      positionSigma95M: nav?.sigma95M,
      navState: nav?.navState,
      gnssDenied: nav?.gnssDenied,
      positionCovariance: nav?.positionCovariance,
      ellipse95: nav?.ellipse95,
      kalmanGain: nav?.kalmanGain ?? null,
    });
  }
  if (trackPoint) {
    const position = geo(datum, trackPoint);
    const summary = advisory
      ? `obstacle range=${advisory.obstacles[0]?.rangeM.toFixed(2) ?? "na"}m occupied=${map.occupied().length} res=${map.resolutionM.toFixed(2)}m ${advisory.recommendation}`
      : `occupancy obstacle occupied=${map.occupied().length} res=${map.resolutionM.toFixed(2)}m`;
    reports.push({
      source: advisory ? "json:drone-sonar" : "json:drone-lidar",
      kind: "contact",
      lat: position.lat,
      lon: position.lon,
      detail: detail(`${primary.vehicle}: ${summary}. Operator approval remains required before any flight action.`),
      sourceRef: trackCell ? `occ:${trackCell.ix}:${trackCell.iy}:${trackCell.iz}` : `sonar:${advisory?.obstacles[0]?.beamId ?? "near"}`,
      callsign: primary.vehicle,
      confidence: ODIN_CONTACT_CONFIDENCE,
      affiliation: "unknown",
      time: nowIso,
    });
  }
  const observations: ArgusObservation[] = [];
  const local: LocalArgusDetection[] = [];
  vehicles.forEach((vehicle, index) => {
    const position = geo(datum, vehicle.pose.position);
    observations.push({
      detection_id: `VEH-${String(index + 1).padStart(4, "0")}`,
      sensor: vehicle.sensorId,
      timestamp: new Date(vehicle.timestampMs).toISOString(),
      lat: position.lat,
      lon: position.lon,
      alt_m: position.altM,
      velocity_mps: 0,
      heading_deg: ((vehicle.pose.yaw * 180 / Math.PI) % 360 + 360) % 360,
      raw_class: "vehicle",
      confidence: 0.9,
      spectrum_anomaly: false,
      is_potential_threat: false,
    });
    local.push({ sensorId: vehicle.sensorId, t: vehicle.timestampMs / 1000, x: vehicle.pose.position.x, y: vehicle.pose.position.y, label: "vehicle" });
  });
  occupied.slice(0, MAX_ARGUS).forEach((cell, index) => {
    const position = geo(datum, cell.center);
    observations.push(observation(cell, index, primary.sensorId, nowIso, position.lat, position.lon, position.altM));
    local.push({ sensorId: primary.sensorId, t: primary.timestampMs / 1000, x: cell.center.x, y: cell.center.y, label: "obstacle" });
  });
  const layer: OdinMapLayer = {
    schema: MAP_LAYER_SCHEMA,
    layer: "occupancy",
    vehicles: vehicles.map((vehicle) => vehicle.vehicle),
    resolutionM: map.resolutionM,
    occupied: occupied.map((cell) => {
      const position = geo(datum, cell.center);
      return { x: cell.center.x, y: cell.center.y, z: cell.center.z, probability: probability(cell.logOdds), lat: position.lat, lon: position.lon, altM: position.altM };
    }),
    controlAuthority: false,
    operatorApprovalRequired: true,
    engagement: "none",
    advisoryOnly: true,
  };
  return {
    schema: 1,
    controlAuthority: false,
    senderVerified: false,
    operatorApprovalRequired: true,
    advisoryOnly: true,
    engagement: "none",
    needsApproval: true,
    transport: "none",
    advisory,
    odin: { reports },
    argus: { observations },
    localArgus: { detections: local },
    mapLayer: layer,
    landing: selectLandingSite(map, primary.pose),
    navMcapBase64: navMcap(vehicles),
  };
}

function navMcap(vehicles: PublishVehicle[]): string | null {
  const samples = vehicles.flatMap((vehicle) => vehicle.nav ? [{
    vehicle: vehicle.vehicle,
    pose: vehicle.pose.position,
    nav: vehicle.nav,
  }] : []);
  if (!samples.length) return null;
  return Buffer.from(encodeNavMcap(samples)).toString("base64");
}

function observation(cell: OccupiedCell, index: number, sensor: string, timestamp: string, lat: number, lon: number, altM: number): ArgusObservation {
  return {
    detection_id: `OCC-${String(index + 1).padStart(4, "0")}`,
    sensor,
    timestamp,
    lat,
    lon,
    alt_m: altM,
    velocity_mps: 0,
    heading_deg: 0,
    raw_class: "unknown",
    confidence: Math.max(0.05, Math.min(0.99, probability(cell.logOdds))),
    spectrum_anomaly: false,
    is_potential_threat: false,
  };
}
