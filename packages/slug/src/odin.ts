/**
 * ODIN ExternalReport and ARGUS observation publishing.
 * Shapes match the merged drone-backend feed. Outputs are advisory.
 * Engagement is none. A position report without a callsign is refused.
 */
import {
  OccupancyMap,
  publishPerception,
  summarizeMcap,
  type AvoidanceAdvisory,
  type ArgusObservation,
  type OdinExternalReport,
  type PublishBundle,
} from "@infinitum/drone-backend";
import { createVehicleFilter, navHealth, type NavHealth } from "@infinitum/nav";
import { writeStatusMcap } from "./comms.ts";
import { cargoSummary, type GroundMission } from "./missions.ts";
import type { VehicleState } from "./vehicle.ts";

export type CommandKind = "contact" | "field-report" | "comms-degraded" | "resupply-request" | "casevac-request" | "position";
export type Affiliation = "friendly" | "neutral" | "unknown";

export interface CommandCoreReport {
  source: string;
  kind: CommandKind;
  lat: number;
  lon: number;
  detail: string;
  sourceRef?: string;
  callsign?: string;
  confidence?: number;
  affiliation?: Affiliation;
  time?: string;
  positionSigma95M?: number;
  navState?: "nominal" | "degraded";
}

const KINDS: readonly CommandKind[] = ["contact", "field-report", "comms-degraded", "resupply-request", "casevac-request", "position"];
const AFFILIATIONS: readonly Affiliation[] = ["friendly", "neutral", "unknown"];

function isStr(value: unknown, max = 280): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

/** Same gate command-core uses: kind, coordinates, detail, and position-requires-callsign. */
export function checkCommandCoreReport(raw: unknown): { ok: true; report: CommandCoreReport } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "not an object" };
  const report = raw as Record<string, unknown>;
  if (!isStr(report.source, 64)) return { ok: false, reason: "missing source" };
  if (!KINDS.includes(report.kind as CommandKind)) return { ok: false, reason: `unknown kind ${String(report.kind)}` };
  if (typeof report.lat !== "number" || !Number.isFinite(report.lat) || report.lat < -90 || report.lat > 90) return { ok: false, reason: "bad lat" };
  if (typeof report.lon !== "number" || !Number.isFinite(report.lon) || report.lon < -180 || report.lon > 180) return { ok: false, reason: "bad lon" };
  if (typeof report.detail !== "string") return { ok: false, reason: "missing detail" };
  if (report.confidence !== undefined && (typeof report.confidence !== "number" || !(report.confidence >= 0 && report.confidence <= 1))) {
    return { ok: false, reason: "confidence outside 0..1" };
  }
  if (report.affiliation !== undefined && !AFFILIATIONS.includes(report.affiliation as Affiliation)) return { ok: false, reason: "bad affiliation" };
  if (report.sourceRef !== undefined && !isStr(report.sourceRef)) return { ok: false, reason: "bad sourceRef" };
  if (report.callsign !== undefined && !isStr(report.callsign, 64)) return { ok: false, reason: "bad callsign" };
  if (report.time !== undefined && (typeof report.time !== "string" || Number.isNaN(Date.parse(report.time)))) return { ok: false, reason: "bad time" };
  if (report.kind === "position" && report.callsign === undefined) return { ok: false, reason: "position report without callsign" };
  const navState = report.navState === "nominal" || report.navState === "degraded" ? report.navState : undefined;
  const sigma = typeof report.positionSigma95M === "number" && Number.isFinite(report.positionSigma95M) ? report.positionSigma95M : undefined;
  return {
    ok: true,
    report: {
      source: report.source,
      kind: report.kind as CommandKind,
      lat: report.lat,
      lon: report.lon,
      detail: report.detail.slice(0, 280),
      sourceRef: report.sourceRef as string | undefined,
      callsign: report.callsign as string | undefined,
      confidence: report.confidence as number | undefined,
      affiliation: report.affiliation as Affiliation | undefined,
      time: report.time as string | undefined,
      positionSigma95M: sigma,
      navState,
    },
  };
}

export class MockOdin {
  readonly accepted: CommandCoreReport[] = [];

  ingest(body: { reports?: unknown[] }): void {
    if (!body.reports || !Array.isArray(body.reports)) throw new Error("reports required");
    const batch: CommandCoreReport[] = [];
    for (const raw of body.reports) {
      const checked = checkCommandCoreReport(raw);
      if (!checked.ok) throw new Error(checked.reason);
      batch.push(checked.report);
    }
    this.accepted.push(...batch);
  }
}

export interface SlugPublishInput {
  callsign: string;
  x: number;
  y: number;
  yaw: number;
  datum: { originLat: number; originLon: number; originAltM: number };
  map: OccupancyMap;
  advisory: AvoidanceAdvisory | null;
  nowIso: string;
  timestampMs: number;
  mission: GroundMission | null;
  state: VehicleState;
  linkQuality: number;
  nav?: NavHealth & { kalmanGain: number[][] | null; gnssDenied?: boolean };
}

export interface SlugPublication {
  bundle: PublishBundle;
  reports: CommandCoreReport[];
  argus: ArgusObservation[];
  mcap: Uint8Array;
  engagement: "none";
  advisoryOnly: true;
}

function navigationOf(input: SlugPublishInput): NavHealth & { kalmanGain: number[][] | null; gnssDenied: boolean } {
  if (input.nav) return { gnssDenied: input.nav.gnssDenied ?? true, ...input.nav };
  const filter = createVehicleFilter({
    axes: 2,
    heading: false,
    position: [input.x, input.y],
    positionVariance: 4,
    velocityVariance: 1,
    processNoise: 0.3,
    degradedSigma95M: 25,
  });
  return { ...navHealth(filter), kalmanGain: null, gnssDenied: true };
}

export function publishSlug(input: SlugPublishInput): SlugPublication {
  const nav = navigationOf(input);
  const bundle = publishPerception(input.map, [{
    vehicle: input.callsign,
    pose: { position: { x: input.x, y: input.y, z: 0 }, yaw: input.yaw, pitch: 0, roll: 0 },
    datum: input.datum,
    sensorId: "slug-lidar",
    timestampMs: input.timestampMs,
    nav: {
      sigma95M: nav.sigma95M,
      navState: nav.navState,
      gnssDenied: nav.gnssDenied,
      positionCovariance: nav.positionCovariance,
      ellipse95: nav.ellipse95,
      kalmanGain: nav.kalmanGain,
    },
  }], input.advisory, input.nowIso);
  if (bundle.engagement !== "none" || bundle.advisoryOnly !== true) throw new Error("SLUG publish lost its advisory flag");
  for (const observation of bundle.argus.observations) {
    if (observation.is_potential_threat !== false) throw new Error("SLUG observation was marked as a threat");
  }
  const position = bundle.odin.reports.find((report) => report.kind === "position");
  if (!position?.callsign) throw new Error("position report without callsign");
  const extras: OdinExternalReport[] = [{
    source: "json:slug",
    kind: "field-report",
    lat: position.lat,
    lon: position.lon,
    detail: `mission ${input.mission?.id ?? "none"} kind ${input.mission?.kind ?? "none"} state ${input.state} cargo ${input.mission ? cargoSummary(input.mission) : "none"}`,
    callsign: input.callsign,
    confidence: 1,
    affiliation: "friendly",
    time: input.nowIso,
  }];
  const extended: CommandCoreReport[] = [];
  if (input.mission?.kind === "resupply") {
    extended.push(extra(position, input, "resupply-request", `resupply ${cargoSummary(input.mission)} state ${input.state}`));
  }
  if (input.mission?.kind === "casevac" && input.mission.casevac) {
    const body = input.mission.casevac;
    extended.push(extra(position, input, "casevac-request", `casevac litter ${body.litterId} priority ${body.priority} released ${body.released} state ${input.state}`));
  }
  if (input.mission?.kind === "relay" && input.linkQuality < (input.mission.relay?.minQuality ?? 0.5)) {
    extended.push(extra(position, input, "comms-degraded", `relay link ${input.linkQuality.toFixed(2)} below ${input.mission.relay?.minQuality ?? 0.5}`));
  }
  const reports: CommandCoreReport[] = [];
  for (const report of [...bundle.odin.reports, ...extras, ...extended]) {
    const checked = checkCommandCoreReport(report);
    if (!checked.ok) throw new Error(checked.reason);
    reports.push(checked.report);
  }
  const mcap = writeStatusMcap(JSON.stringify({ reports, engagement: "none", advisoryOnly: true, navState: nav.navState, sigma95M: nav.sigma95M }), BigInt(input.timestampMs) * 1_000_000n, "slug/status", {
    covarianceJson: JSON.stringify({ positionCovariance: nav.positionCovariance, ellipse95: nav.ellipse95, sigma95M: nav.sigma95M, navState: nav.navState, engagement: "none" }),
    gainJson: JSON.stringify({ gain: nav.kalmanGain, navState: nav.navState, engagement: "none" }),
  });
  const summary = summarizeMcap(mcap);
  if (summary.engagement !== "none" || summary.messageCount < 1) throw new Error("MCAP status log was not readable");
  return { bundle, reports, argus: bundle.argus.observations, mcap, engagement: "none", advisoryOnly: true };
}

function extra(position: OdinExternalReport, input: SlugPublishInput, kind: CommandKind, detail: string): CommandCoreReport {
  return {
    source: "json:slug",
    kind,
    lat: position.lat,
    lon: position.lon,
    detail,
    callsign: input.callsign,
    confidence: 1,
    affiliation: "friendly",
    time: input.nowIso,
  };
}
