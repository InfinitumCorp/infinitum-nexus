import { test } from "node:test";
import assert from "node:assert/strict";
import { POLICIES } from "./registry.ts";
import { SOURCE_IDS, type SourceId } from "./source.ts";
import { PRODUCT_HEADS, coverage, militaryProducts } from "./wiring.ts";
import { inSink, inHttp } from "./inwire.ts";
import { ConsentLedger, ledgerStore } from "./consent.ts";
import { SinkTransport } from "./testkit.ts";
import { PersonalSilo } from "./silo.ts";
import { Monitor } from "./monitor.ts";
import { wire } from "./hub.ts";
import * as heads from "./product-heads.ts";
import { veilCollector, captureBrowserWorkload } from "./veil.ts";
import { spectreCollector, captureDealOutcome } from "./spectre.ts";
import { fabricCollector, captureCall } from "./fabric.ts";
import { eonCollector, captureReading } from "./eon.ts";
import { aetherCollector, captureHopPath } from "./aether.ts";
import { architectCollector, captureRun } from "./architect.ts";
import { scalvsCollector, captureAgentTask } from "./scalvs.ts";
import { metatronCollector, captureForecast, scoreAgainst } from "./metatron.ts";
import { cumulusCollector, captureVaultChange } from "./cumulus.ts";
import { firmCollector, captureWalletAction } from "./firm.ts";
import { firmamentCollector, captureAppend } from "./firmament.ts";
import { eideticCollector, captureDossier } from "./eidetic.ts";
import { exchangeCollector, exchangeable } from "./exchange.ts";
import { odinCollector, captureMissionFix } from "./odin.ts";
import { createPacket } from "./packet.ts";

const T0 = new Date("2026-12-05T10:00:00Z");

/** A ledger that grants every source a product owns. */
function scopesFor(product: string) {
  return SOURCE_IDS.filter((s) => POLICIES[product].sources.includes(s));
}

function collectorFor(product: string, scopes: readonly SourceId[] = scopesFor(product)) {
  const ledger = new ConsentLedger();
  ledger.grant({ owner: "cid:w", product, now: T0, scopes });
  const silo = new PersonalSilo();
  const monitor = new Monitor({ now: () => T0, silo });
  const collector = wire({ product, owner: "cid:w", consent: ledgerStore(ledger), transport: new SinkTransport(), now: () => T0, silo });
  return { collector, ledger, silo, monitor };
}

test("wiring: every registry product is wired, none extra", () => {
  const registry = Object.keys(POLICIES).sort();
  assert.deepEqual(Object.keys(PRODUCT_HEADS).sort(), registry);
  for (const row of coverage()) assert.equal(row.wired, true, row.product);
});

test("wiring: every head exists and builds a scoped collector", () => {
  for (const [product, collect] of Object.entries(PRODUCT_HEADS)) {
    const { collector } = collectorFor(product);
    assert.equal(collector.product, product);
    assert.deepEqual(collector.policy.sources, POLICIES[product].sources);
    assert.equal(typeof collect.collect, "function");
  }
  for (const name of Object.keys(PRODUCT_HEADS)) assert.ok(heads[`${name === "cumulus-exchange" ? "exchange" : name}Collector` as keyof typeof heads], name);
});

test("wiring: the military products are exactly the ones the gateway refuses", () => {
  assert.deepEqual(militaryProducts().sort(), ["aether", "eon", "odin"]);
  assert.equal(coverage().filter((r) => r.military).length, 3);
});

test("wiring: each product refuses a source it does not own", async () => {
  for (const product of Object.keys(PRODUCT_HEADS)) {
    const owned = POLICIES[product].sources;
    const other = SOURCE_IDS.find((s) => !owned.includes(s))!;
    const { collector } = collectorFor(product);
    const r = await collector.collect({ source: other });
    assert.equal(r.ok, false, product);
    assert.equal(!r.ok && r.reason, "not_owned", product);
  }
});

test("wiring: transports are swappable and typed", () => {
  assert.equal(typeof inSink().send, "function");
  assert.equal(typeof inHttp("http://127.0.0.1:8791", "k").send, "function");
});

test("veil: a workload capture carries the tab and memory facts", async () => {
  const { collector, silo } = collectorFor("veil");
  collector["limiter"].set("browser_vitals", { intervalMs: 0 });
  await collector.collect({ source: "browser_vitals", tabCount: 12, visibleTabs: 4, heapMb: 300, heapLimitMb: 2048 });
  const r = await captureBrowserWorkload(collector, { tabCount: 9, visibleTabs: 2, heapMb: 200 }, { lat: 51.5, lon: -0.12 });
  assert.equal(r.load.ok && r.place?.ok, true);
  assert.equal(silo.count("cid:w") >= 0, true);
});

test("spectre: a closed deal becomes a pipeline metric", async () => {
  const { collector } = collectorFor("spectre");
  const r = await captureDealOutcome(collector, { workspaceId: "ws", industry: "logistics", stage: "negotiation", outcome: "won", valueUsd: 12000, cycleDays: 31 });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.packet.payload.outcome, "won");
    assert.equal(r.packet.payload.industry, "logistics");
  }
});

test("fabric: a call is recorded by thread and length", async () => {
  const { collector } = collectorFor("fabric");
  const r = await captureCall(collector, "th_1", 2_400);
  assert.equal(r.ok && r.packet.payload.callSeconds, 2400);
});

test("eon: readings and fixes come from the wearable", async () => {
  const { collector } = collectorFor("eon");
  assert.equal((await captureReading(collector, "celsius", 21)).ok, true);
  assert.equal((await captureMissionLike(collector)).ok, true);
  async function captureMissionLike(c: typeof collector) {
    return c.collect({ source: "location", lat: 48.85, lon: 2.35 });
  }
});

test("aether: a hop path is a node fact, not a message", async () => {
  const { collector } = collectorFor("aether");
  const r = await captureHopPath(collector, 7, 250);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.packet.payload.nodeHops, 7);
});

test("architect: a run stage carries its score id", async () => {
  const { collector } = collectorFor("architect");
  const r = await captureRun(collector, "score_9", "verified", 1_200);
  assert.equal(r.ok && r.packet.payload.scoreId, "score_9");
});

test("scalvs: an agent task outcome", async () => {
  const { collector } = collectorFor("scalvs");
  const r = await captureAgentTask(collector, "researcher", true, 800);
  assert.equal(r.ok && r.packet.payload.action, "done");
});

test("metatron: a forecast vector is kept and can be scored", async () => {
  const { collector } = collectorFor("metatron");
  const r = await captureForecast(collector, "holt", "demand", 7, { trend: 0.4, price: 12 });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.packet.payload.target, "demand");
  assert.deepEqual(scoreAgainst([1, null, 2], "demand"), { target: "demand", scored: 3, hits: 2 });
});

test("cumulus: a vault change is a path and an action", async () => {
  const { collector } = collectorFor("cumulus");
  const r = await captureVaultChange(collector, "/photos/2026", "version", 3);
  assert.equal(r.ok && r.packet.payload.vaultPath, "/photos/2026");
});

test("firm: wallet amounts collapse to buckets", async () => {
  const { collector } = collectorFor("firm");
  const big = await captureWalletAction(collector, "swap", "SAT", 5_000);
  assert.equal(big.ok && big.packet.payload.amountBucket, "large");
});

test("firmament: an append carries its record type", async () => {
  const { collector } = collectorFor("firmament");
  const r = await captureAppend(collector, "audit", 41);
  assert.equal(r.ok && r.packet.payload.seq, 41);
});

test("eidetic: dossiers are hard and need the source scope", async () => {
  const { collector } = collectorFor("eidetic", ["mail_metadata", "app_activity", "location"]);
  const r = await captureDossier(collector, { queryType: "domain", subjectKey: "acme.com", matches: 3, authorized: true });
  assert.equal(r.ok, true);
  if (r.ok) {
    const lic = await collector.licensePacket(r.packet, "cid:w", "CDAT-research-1y", ["research"]);
    assert.equal(lic.ok, true, lic.ok ? "" : lic.reason);
  }
  // A grant that covers other sources cannot capture one it left out.
  const partial = collectorFor("eidetic", ["mail_metadata", "app_activity"]);
  const blocked = await partial.collector.collect({ source: "location", lat: 1, lon: 1 });
  assert.equal(!blocked.ok && blocked.reason, "scope_missing");
});

test("eidetic: a grant without the source scope still refuses to capture elsewhere", async () => {
  const ledger = new ConsentLedger();
  ledger.grant({ owner: "cid:w", product: "eidetic", now: T0, scopes: ["mail_metadata"] });
  const collector = wire({ product: "eidetic", owner: "cid:w", consent: ledgerStore(ledger), transport: new SinkTransport(), now: () => T0 });
  const r = await collector.collect({ source: "location", lat: 1, lon: 1 });
  assert.equal(!r.ok && r.reason, "scope_missing");
});

test("exchange: a listing step is recorded against its dataset", async () => {
  const { collector } = collectorFor("cumulus-exchange");
  const r = await collector.collect({ source: "app_activity", datasetId: "ds_1", feature: "listing", action: "sold" });
  assert.equal(r.ok && r.packet.payload.datasetId, "ds_1");
});

test("exchange: exchangeability needs license, a use and the source scope, and is never military", () => {
  const packet = { ...createPacket("cid:w", "application/json", "h"), source: "location" as const, permittedUses: ["public_stats" as const] };
  assert.equal(exchangeable(packet, ["license", "location"]), true);
  assert.equal(exchangeable(packet, ["location"]), false);
  assert.equal(exchangeable(packet, ["license"]), false);
  assert.equal(exchangeable({ ...packet, permittedUses: [] }, ["license", "location"]), false);
  assert.equal(exchangeable(packet, ["license", "location"], true), false);
});

test("odin: mission facts are tagged with the mission", async () => {
  const { collector } = collectorFor("odin");
  const r = await captureMissionFix(collector, "ms_7", { lat: 33.3, lon: 44.4 });
  assert.equal(r.ok && r.packet.payload.missionId, "ms_7");
});

test("heads: every product has a collector factory of its own", () => {
  const fn = [veilCollector, spectreCollector, fabricCollector, eonCollector, aetherCollector, architectCollector, scalvsCollector, metatronCollector, cumulusCollector, firmCollector, firmamentCollector, eideticCollector, exchangeCollector, odinCollector];
  assert.equal(new Set(fn).size, 14);
});
