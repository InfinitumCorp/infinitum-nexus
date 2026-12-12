import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeMcap } from "@infinitum/drone-backend";
import { SLUG_ENGAGEMENT } from "./index.ts";
import { MockOdin } from "./odin.ts";
import { simulateCasevac, simulateRelay, simulateResupply } from "./sim.ts";

test("resupply, CASEVAC and relay run against a mock ODIN feed", () => {
  assert.equal(SLUG_ENGAGEMENT, "none");
  const odin = new MockOdin();
  const resupply = simulateResupply();
  odin.ingest({ reports: resupply.reports });
  assert.equal(resupply.state, "idle");
  assert.equal(resupply.pathAvoidsWall, true);
  assert.ok(resupply.occupied >= 1);
  assert.ok(odin.accepted.some((report) => report.kind === "position" && report.callsign === "SLUG-001"));
  assert.ok(odin.accepted.some((report) => report.kind === "resupply-request"));
  assert.equal(summarizeMcap(resupply.mcap).messageCount, 1);
  assert.equal(summarizeMcap(resupply.mcap).engagement, "none");

  const casevac = simulateCasevac();
  odin.ingest({ reports: casevac.reports });
  assert.equal(casevac.released, true);
  assert.equal(casevac.state, "idle");
  assert.ok(odin.accepted.some((report) => report.kind === "casevac-request" && report.callsign === "SLUG-002"));

  const relay = simulateRelay();
  odin.ingest({ reports: relay.reports });
  assert.equal(relay.stationKept, true);
  assert.equal(relay.held, true);
  assert.equal(relay.returned, true);
  assert.ok(odin.accepted.some((report) => report.kind === "comms-degraded" && report.callsign === "SLUG-003"));
  assert.ok(odin.accepted.every((report) => report.kind !== "contact" || report.confidence === undefined || report.confidence <= 0.5));
});
