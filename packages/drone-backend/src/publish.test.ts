/**
 * End-to-end fixtures for the ODIN command-core feed gate and the ARGUS
 * Observe observation shape. The gates below restate the published rules
 * (ExternalReport validation, AO projection, decision confidence, commander
 * approval). They are not a copy of those repositories, and they never
 * approve a course of action on behalf of the mapping publisher.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FusionEngine } from "../../argus/src/fusion.ts";
import { flattenPose } from "./mapping/math.ts";
import { integrateLidar, integrateSonar, publishStored, type StoredMap } from "./mapping/archive.ts";
import { ODIN_CONTACT_CONFIDENCE, type OdinExternalReport } from "./mapping/publish.ts";

const AO = { originLat: 38.5, originLon: -77.6, sizeKm: 100 };
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LON = 111320;
const DECISION_CONFIDENCE = 0.55;

interface Asset { callsign: string; x: number; y: number }
interface Track { id: string; confidence: number; affiliation: string }
interface Decision { id: string; status: "open"; trackId: string }
interface MockState {
  assets: Asset[];
  tracks: Track[];
  decisions: Decision[];
  tasks: unknown[];
  ledger: string[];
  role: "analyst" | "commander";
}

function project(lat: number, lon: number) {
  const midLat = AO.originLat + AO.sizeKm / M_PER_DEG_LAT / 2;
  return {
    x: ((lon - AO.originLon) * M_PER_DEG_LON * Math.cos((midLat * Math.PI) / 180)) / 1000 / AO.sizeKm * 100,
    y: ((lat - AO.originLat) * M_PER_DEG_LAT) / 1000 / AO.sizeKm * 100,
  };
}

function checkReport(raw: OdinExternalReport): { ok: true } | { ok: false; reason: string } {
  const kinds = ["contact", "field-report", "comms-degraded", "resupply-request", "casevac-request", "position"];
  if (!kinds.includes(raw.kind)) return { ok: false, reason: `unknown kind ${raw.kind}` };
  if (raw.lat < -90 || raw.lat > 90 || raw.lon < -180 || raw.lon > 180) return { ok: false, reason: "bad lat/lon" };
  if (raw.detail.length < 1 || raw.detail.length > 280) return { ok: false, reason: "bad detail" };
  if (raw.source.length < 1 || raw.source.length > 64) return { ok: false, reason: "bad source" };
  if (raw.confidence !== undefined && !(raw.confidence >= 0 && raw.confidence <= 1)) return { ok: false, reason: "confidence" };
  if (raw.kind === "position" && !raw.callsign) return { ok: false, reason: "position report without callsign" };
  const pos = project(raw.lat, raw.lon);
  if (pos.x < 0 || pos.x > 100 || pos.y < 0 || pos.y > 100) return { ok: false, reason: "outside the operating area" };
  return { ok: true };
}

/** Ingest like command-core: position updates an own asset; a contact becomes a track and opens a decision only at >= 0.55. */
function ingest(state: MockState, reports: OdinExternalReport[]) {
  const rejected: string[] = [];
  for (const report of reports) {
    const checked = checkReport(report);
    if (!checked.ok) { rejected.push(checked.reason); continue; }
    const pos = project(report.lat, report.lon);
    if (report.kind === "position") {
      const asset = state.assets.find((item) => item.callsign === report.callsign);
      if (!asset) { rejected.push(`no own asset called ${report.callsign}`); continue; }
      asset.x = pos.x; asset.y = pos.y;
      continue;
    }
    const track = state.tracks[0] ?? { id: "TRK-1", confidence: 0, affiliation: "unknown" };
    if (!state.tracks.length) state.tracks.push(track);
    track.confidence = track.confidence === 0 ? report.confidence ?? 0.5 : 1 - (1 - track.confidence) * (1 - (report.confidence ?? 0.5));
    if (track.affiliation === "unknown" && track.confidence >= DECISION_CONFIDENCE && !state.decisions.some((item) => item.trackId === track.id)) {
      state.decisions.push({ id: "DP-1", status: "open", trackId: track.id });
      state.ledger.push("decision-point.raised");
    }
  }
  return rejected;
}

function approve(state: MockState) {
  if (state.role !== "commander") {
    state.ledger.push("approval.denied");
    throw new Error("Only a commander can approve a course of action.");
  }
  state.ledger.push("coa.approved");
}

function frame(points: number[][]) {
  return {
    model: "generic" as const,
    sensorId: "lidar-1",
    timestampMs: 1_700_000_000_000,
    pose: flattenPose({ position: { x: 0, y: 0, z: 1 }, yaw: 0, pitch: 0, roll: 0 }),
    datum: { originLat: 38.9, originLon: -77.2, originAltM: 50 },
    points,
  };
}

test("LiDAR and sonar publish into ODIN and ARGUS without approving an engagement", () => {
  const ctx = { product: "daemon", vehicle: "unit-1", registrationCommit: "b".repeat(64), log: "scan", updatedAt: "2026-12-12T19:00:00.000Z" };
  const lidar = integrateLidar(null, frame([[4, 0, 0], [4, 0.6, 0], [4, -0.6, 0.2]]), ctx);
  const sonar = integrateSonar(lidar.stored, {
    kind: "ultrasonic", sensorId: "sonar-1", timestampMs: 1_700_000_001_000, pose: frame([]).pose, datum: null,
    beams: [{ id: "down", azimuthDeg: 0, elevationDeg: -90, rangeM: 0.35, maxRangeM: 6 }],
  }, "landing", { ...ctx, log: "sonar" });
  const bundle = publishStored([sonar.stored], "2026-12-12T19:00:01.000Z");
  assert.equal(bundle.transport, "none");
  assert.equal(bundle.engagement, "none");
  assert.equal(bundle.needsApproval, true);
  assert.equal(bundle.controlAuthority, false);
  assert.equal(bundle.advisory?.recommendation, "abort-landing");
  assert.equal(bundle.advisory?.needsApproval, true);
  assert.equal(bundle.odin.reports.filter((report) => report.kind === "contact").length, 1);
  assert.equal(bundle.odin.reports.filter((report) => report.kind === "position").length, 1);
  assert.ok(bundle.odin.reports.every((report) => report.kind === "position" || report.confidence === ODIN_CONTACT_CONFIDENCE));
  assert.ok(bundle.argus.observations.every((item) => item.is_potential_threat === false && item.spectrum_anomaly === false));
  assert.ok(bundle.argus.observations.some((item) => item.raw_class === "unknown"));
  assert.equal(bundle.mapLayer.schema, "infinitum.drone-backend.map-layer.v1");
  assert.ok(bundle.mapLayer.occupied.length >= 1);
  assert.equal(JSON.stringify(bundle).includes("\"type\":\"approve\""), false);
  assert.equal(JSON.stringify(bundle).includes("coa.approved"), false);

  const state: MockState = { assets: [{ callsign: "unit-1", x: 0, y: 0 }], tracks: [], decisions: [], tasks: [], ledger: [], role: "analyst" };
  const rejected = ingest(state, bundle.odin.reports);
  assert.deepEqual(rejected, []);
  assert.equal(state.tracks.length, 1);
  assert.ok(state.tracks[0]!.confidence < DECISION_CONFIDENCE);
  assert.equal(state.decisions.length, 0);
  assert.equal(state.tasks.length, 0);
  assert.ok(state.assets[0]!.x > 0 && state.assets[0]!.y > 0);
  assert.throws(() => approve(state), /Only a commander can approve/);
  assert.ok(state.ledger.includes("approval.denied"));
  assert.equal(state.ledger.includes("coa.approved"), false);

  const second = ingest(state, bundle.odin.reports.filter((report) => report.kind === "contact"));
  assert.deepEqual(second, []);
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0]!.status, "open");
  assert.equal(state.tasks.length, 0);

  const obstacles = bundle.localArgus.detections.filter((item) => item.label === "obstacle");
  assert.ok(obstacles.length >= 1);
  const engine = new FusionEngine([{ id: obstacles[0]!.sensorId, kind: "other", sigmaM: 1 }]);
  const sample = obstacles[0]!;
  for (let scan = 0; scan < 3; scan++) engine.ingest([{ sensorId: sample.sensorId, t: scan, x: sample.x, y: sample.y, label: "obstacle" }]);
  const picture = engine.picture();
  assert.equal(picture.length, 1);
  assert.equal(picture[0]!.status, "confirmed");
  assert.equal(picture[0]!.label, "obstacle");
  assert.equal(picture[0]!.classification, undefined);

  const reference = bundle.argus.observations.filter((item) => item.raw_class === "unknown");
  const alerts = reference.filter((item) => item.is_potential_threat || item.raw_class === "unknown" && item.confidence > 1);
  assert.equal(alerts.length, 0);
  assert.ok(reference.every((item) => Number.isFinite(item.lat) && Number.isFinite(item.lon)));
});

test("a stored map without a datum cannot be published as a geographic feed", () => {
  const ctx = { product: "pollen", vehicle: "bee-1", registrationCommit: "c".repeat(64), log: "scan", updatedAt: "2026-12-12T19:00:00.000Z" };
  const lidar = integrateLidar(null, { ...frame([[3, 0, 0]]), datum: null, sensorId: "lidar-2" }, ctx);
  assert.throws(() => publishStored([lidar.stored], ctx.updatedAt), /datum/);
  const empty: StoredMap[] = [];
  assert.throws(() => publishStored(empty, ctx.updatedAt), /No occupancy maps/);
});
