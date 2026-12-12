import assert from "node:assert/strict";
import { test } from "node:test";
import { OccupancyMap, summarizeMcap } from "@infinitum/drone-backend";
import { checkCommandCoreReport, MockOdin, publishSlug } from "./odin.ts";
import { resupplyMission } from "./missions.ts";

test("position reports need a callsign and the mock feed rejects a bad batch", () => {
  const odin = new MockOdin();
  assert.equal(checkCommandCoreReport({ source: "json:slug", kind: "position", lat: 1, lon: 2, detail: "x" }).ok, false);
  const ok = checkCommandCoreReport({
    source: "json:slug",
    kind: "position",
    lat: 38.5,
    lon: -77.6,
    detail: "pose",
    callsign: "SLUG-001",
    time: "2026-12-13T00:00:00.000Z",
  });
  assert.equal(ok.ok, true);
  odin.ingest({ reports: [ok.ok ? ok.report : {}] });
  assert.equal(odin.accepted.length, 1);
  assert.throws(() => odin.ingest({ reports: [{ source: "json:slug", kind: "position", lat: 1, lon: 2, detail: "x" }] }), /callsign/);
});

test("publish keeps engagement off and logs MCAP", () => {
  const mission = resupplyMission({
    id: "r1",
    home: { x: 0, y: 0 },
    fence: [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }],
    manifest: [{ sku: "water", qty: 1, massKg: 2 }],
    drops: [{ id: "d1", x: 1, y: 0 }],
  });
  const published = publishSlug({
    callsign: "SLUG-001",
    x: 1,
    y: 0,
    yaw: 0,
    datum: { originLat: 38.5, originLon: -77.6, originAltM: 100 },
    map: new OccupancyMap(0.5, 6),
    advisory: null,
    nowIso: "2026-12-13T00:00:00.000Z",
    timestampMs: 1_000,
    mission,
    state: "en-route",
    linkQuality: 0.9,
  });
  assert.equal(published.engagement, "none");
  assert.ok(published.reports.some((report) => report.kind === "position" && report.callsign === "SLUG-001"));
  assert.ok(published.reports.some((report) => report.kind === "resupply-request"));
  assert.ok(published.argus.every((observation) => observation.is_potential_threat === false));
  assert.equal(summarizeMcap(published.mcap).engagement, "none");
});
