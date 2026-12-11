// Р’В© Infinitum CorporationР’В®. All rights reserved.
/**
 * The collection core, end to end: consent gates, redaction, quality, budget, catchers, silo,
 * licensing, provenance, budget receipts, pointer clock, registry and the monitor.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConsentLedger, ledgerStore, checkConsent } from "./consent.ts";
import { redactString, redactPayload, restrictFields } from "./redact.ts";
import { SOURCES, sourceDef } from "./source.ts";
import { fixPayload, defineGeofence, fenceCrossings, geohashCentre, speedAnomaly } from "./location.ts";
import { vitalsPayload, pressure, readVitalsEnvironment } from "./telemetry.ts";
import { reading, isStuck, rmsToDb, summarise, SensorWindow } from "./sensor.ts";
import { mediaPayload, bitrate } from "./media.ts";
import { AccountRegistry, STALE_AFTER_MS } from "./account.ts";
import { scoreQuality, qualityReport } from "./quality.ts";
import { RateLimiter, rateRule } from "./rate.ts";
import { DailyBudget, dayKey, limitText, signReceipt, verifyReceipt } from "./budget.ts";
import { DropLog } from "./drop.ts";
import { matchCatcher, BUILTIN_CATCHERS, catcher } from "./catcher.ts";
import { selectSurvivors, coverage } from "./survivor.ts";
import { coach, profileCoverage } from "./coach.ts";
import { policy, activeSources } from "./policy.ts";
import { POLICIES } from "./registry.ts";
import { Collector, wire, zoneOffsetMinutes, pointerNow } from "./hub.ts";
import { Monitor } from "./monitor.ts";
import { HttpTransport, Outbox } from "./push.ts";
import { SinkTransport } from "./testkit.ts";
import { PersonalSilo } from "./silo.ts";
import { WIRE, wireAny } from "./products.ts";
import { saveState, loadState } from "./persist.ts";
import { readVitalsFile, ingestVitalsFile, vitalsPath, liveMarker, clearVitals } from "./vitals.ts";
import { Ledger, generateSigner } from "@infinitum/firmament";

const T0 = new Date("2026-12-05T10:00:00Z");
const clock = (start = T0) => {
  let t = start.getTime();
  return { now: () => new Date(t), bump: (ms: number) => (t += ms) };
};

async function rig(product = "veil", opts: { consents?: boolean; sources?: string } = {}) {
  const c = clock();
  const consent = new ConsentLedger();
  const consentProduct = product === "cumulus-exchange" ? "cumulus-exchange" : product;
  if (opts.consents !== false) {
    consent.grant({ owner: "cid:alice", product: consentProduct, now: c.now(), scopes: [...BASE_SCOPES, ...SOURCE_SCOPES] });
  }
  const transport = new SinkTransport();
  const coll = wire({ product, owner: "cid:alice", consent: ledgerStore(consent), transport, now: c.now });
  return { coll, transport, consent, c, product };
}

import { BASE_SCOPES, type ConsentScope } from "./consent.ts";
const SOURCE_SCOPES: ConsentScope[] = ["location", "browser_vitals", "app_activity", "mail_metadata", "sensor", "media", "geofence", "forecast_feature"];

const veilVitals = { tabCount: 6, visibleTabs: 3, heapMb: 100, heapLimitMb: 900, batteryPct: 70, charging: false, connection: "4g", rttMs: 40 };

// РІвЂќР‚РІвЂќР‚ consent РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("consent: nothing is captured without a grant", async () => {
  const { coll, transport } = await rig("veil", { consents: false });
  const r = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "no_consent");
  assert.equal(transport.count(), 0);
});

test("consent: pause, resume, withdraw and expiry each stop collection", async () => {
  const { coll, consent, c } = await rig();
  consent.pause("cid:alice", "veil");
  assert.equal((await coll.collect({ source: "browser_vitals", ...veilVitals })).ok, false);
  consent.resume("cid:alice", "veil");
  assert.equal((await coll.collect({ source: "browser_vitals", ...veilVitals })).ok, true);
  consent.expire("cid:alice", "veil");
  const expired = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.equal(!expired.ok && expired.reason, "consent_expired");
  consent.resume("cid:alice", "veil");
  consent.withdraw("cid:alice", "veil");
  const withdrawn = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.equal(!withdrawn.ok && withdrawn.reason, "consent_withdrawn");
});

test("consent: a grant expires on its own TTL", () => {
  const ledger = new ConsentLedger();
  const g = ledger.grant({ owner: "cid:a", product: "veil", ttlDays: 1, now: T0 });
  const later = new Date(T0.getTime() + 2 * 86_400_000);
  assert.deepEqual(checkConsent(g, "location", later).ok, false);
  assert.equal(ledger.get("cid:a", "veil")?.expiresAt?.startsWith("2026-12-06"), true);
});

test("consent: re-granting widens scopes and keeps the original date", () => {
  const ledger = new ConsentLedger();
  const g = ledger.grant({ owner: "cid:a", product: "veil", now: T0 });
  const wider = ledger.grant({ owner: "cid:a", product: "veil", scopes: ["location"], now: new Date(T0.getTime() + 1000) });
  assert.ok(wider.scopes.includes("location"));
  assert.ok(wider.scopes.includes("capture"));
  assert.equal(wider.grantedAt, g.grantedAt);
  assert.equal(ledger.forOwner("cid:a").length, 1);
});

test("consent: a source scope must be granted for that source", async () => {
  const consent = new ConsentLedger();
  consent.grant({ owner: "cid:alice", product: "veil", now: T0 });
  const coll = wire({ product: "veil", owner: "cid:alice", consent: ledgerStore(consent), transport: new SinkTransport(), now: () => T0 });
  const r = await coll.collect({ source: "location", geohash: "9q8yyk8y" });
  assert.equal(!r.ok && r.reason, "scope_missing");
});

// РІвЂќР‚РІвЂќР‚ redaction РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("redaction: every secret shape is replaced and reported", () => {
  // Made up, not real credentials. Both keep the shape the patterns look for (AKIA + 16 uppercase,
  // sk_live_ + 16) so the redactor applies, and say EXAMPLE so the repo-wide secret scan can tell
  // them from a real key.
  const input = "mail a@b.co ip 10.1.2.3 aws AKIAEXAMPLEEXAMPLEXY jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkey Bearer abcdefghijklmnop sk_live_exampleexample password=hunter2 at 51.507400,-0.127800";
  const r = redactString("note", input);
  for (const kind of ["email", "ip", "token", "secret", "coordinates"]) {
    assert.ok(r.redactions.some((x) => x.kind === kind), `missing ${kind}`);
  }
  assert.ok(r.value.includes("a@b.co") === false);
  assert.ok(r.value.includes("AKIA") === false);
  assert.ok(r.value.includes("hunter2") === false);
  assert.ok(r.value.includes("51.5074") === false);
});

test("redaction: deep payloads, arrays and unlisted fields", () => {
  const r = redactPayload({ note: "x@y.io", nested: { list: ["11.22.33.44"] } });
  assert.equal(r.payload.note, "[email]");
  assert.deepEqual(r.payload.nested, { list: ["[ip]"] });
  assert.equal(r.redactions.length, 2);
  const s = restrictFields({ a: 1, b: 2 }, ["a"]);
  assert.deepEqual(s.payload, { a: 1 });
  assert.equal(s.redactions[0].field, "b");
});

// РІвЂќР‚РІвЂќР‚ sources and location РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("sources: every source declares fields, a rate and a media type", () => {
  for (const id of Object.keys(SOURCES)) {
    const def = sourceDef(id);
    assert.ok(def.fields.length > 0);
    assert.ok(Number.isInteger(def.rateMs));
    assert.match(def.mediaType, /json/);
  }
});

test("location: masking degrades precision and reports it", () => {
  const { payload, redactions } = fixPayload({ lat: 51.5074, lon: -0.1278, accuracyM: 12.4 }, { maskPrecise: true });
  assert.equal(payload.lat, "[precise]");
  assert.equal(String(payload.geohash).length, 5);
  assert.match(String(payload.plus), /^area /);
  assert.equal(payload.accuracyM, 12);
  assert.equal(redactions.filter((r) => r.kind === "precision").length >= 3, true);
  const full = fixPayload({ lat: 51.5074, lon: -0.1278 }, { maskPrecise: false });
  assert.equal(full.payload.lat, 51.5074);
  assert.equal(String(full.payload.geohash).length, 8);
});

test("location: a bad fix fails, a geohash round-trips", () => {
  assert.throws(() => fixPayload({ lat: 91, lon: 0 }), /lat/);
  assert.throws(() => fixPayload({ lat: NaN, lon: 0 }), /finite/);
  const c = geohashCentre("gcpu");
  assert.ok(Math.abs(c.lat - 51.5) < 0.2 && Math.abs(c.lon + 0.13) < 0.3);
});

test("location: fences fire on entry and exit only", () => {
  const home = defineGeofence("home", "Home", { lat: 51.5, lon: -0.12 }, 500);
  const inside = fenceCrossings({ lat: 51.5001, lon: -0.1201 }, [home], new Set());
  assert.equal(inside.crossings[0].event, "enter");
  const stillIn = fenceCrossings({ lat: 51.5, lon: -0.12 }, [home], inside.inside);
  assert.equal(stillIn.crossings.length, 0);
  const out = fenceCrossings({ lat: 51.6, lon: -0.12 }, [home], inside.inside);
  assert.equal(out.crossings[0].event, "exit");
  assert.equal(speedAnomaly({ lat: 0, lon: 0 }, { lat: 0, lon: 0.01 }, 1).anomalous, true);
});

// РІвЂќР‚РІвЂќР‚ telemetry, sensors, media РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("telemetry: missing APIs are null, pressure is named", () => {
  const p = vitalsPayload({ env: "document" }, 50, 2);
  assert.equal(p.batteryPct, null);
  assert.equal(pressure(p), "tabs");
  const q = vitalsPayload({ env: "document", memory: { usedJSHeapSize: 90 * 1024 * 1024, jsHeapSizeLimit: 100 * 1024 * 1024 }, battery: { level: 0.5, charging: true } }, 3, 1);
  assert.equal(q.heapMb, 90);
  assert.equal(q.batteryPct, 50);
  assert.equal(pressure(q), "memory");
  assert.equal(readVitalsEnvironment({}).env, "worker");
});

test("sensors: range, rounding, stuck series and dB", () => {
  assert.deepEqual(reading("hpa", 1013.27), { kind: "hpa", value: 1013.3, unit: "hPa" });
  assert.throws(() => reading("lux", -1), /within/);
  assert.equal(isStuck([1, 1, 1, 1, 1]), true);
  assert.equal(isStuck([1, 1, 1, 1, 2]), false);
  assert.equal(rmsToDb(1), 0);
  assert.equal(Math.round(rmsToDb(0.5)), -6);
  const w = new SensorWindow();
  for (let i = 0; i < 6; i++) w.push("lux", 20);
  assert.equal(w.stuck("lux"), true);
  assert.equal(summarise([1, 3]).mean, 2);
});

test("media: burst facts are validated and faces counted", () => {
  const p = mediaPayload({ shot: "clip", frames: 30, durationMs: 2000, byteSize: 4000 }, [{ x: 0, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 0, height: 0 }]);
  assert.equal(p.faces, 2);
  assert.equal(p.facesRedacted, 1);
  assert.equal(bitrate({ frames: 30, durationMs: 2000, byteSize: 4000 }), 16_000);
  assert.throws(() => mediaPayload({ shot: "photo", frames: 0, byteSize: 1 }), /frames/);
});

// РІвЂќР‚РІвЂќР‚ quality РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("quality: stale, thin and coarse payloads score below a good one", () => {
  const def = sourceDef("mail_metadata");
  const good = scoreQuality({ payload: { direction: "in", senderDomain: "a.com", recipientCount: 3, sizeBytes: 900, subjectChars: 20, hasAttachment: false }, source: def, observedAt: T0, now: T0 });
  const old = scoreQuality({ payload: { direction: "in" }, source: def, observedAt: new Date(T0.getTime() - 30 * 60_000), now: T0 });
  assert.equal(good.score, 1);
  assert.ok(old.score < good.score);
  const rep = qualityReport({ payload: {}, source: def, observedAt: T0, now: T0 });
  assert.ok(rep.problems.length > 0);
  const coarse = scoreQuality({ payload: { direction: "in", senderDomain: "a.com", recipientCount: 1, sizeBytes: 2, subjectChars: 3, hasAttachment: true }, source: sourceDef("location"), observedAt: T0, now: T0, accuracyM: 400 });
  assert.ok(coarse.accuracy < 0.5);
});

// РІвЂќР‚РІвЂќР‚ rates РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("rate: the second call waits, then passes, and holds are reported", () => {
  let t = 0;
  const limiter = new RateLimiter(() => t);
  limiter.set("location", rateRule(1000));
  assert.equal(limiter.attempt("location").emit, true);
  const held = limiter.attempt("location");
  assert.deepEqual(held, { emit: false, waitMs: 1000, reason: "rate" });
  t = 1000;
  const back = limiter.attempt("location");
  assert.deepEqual(back, { emit: true, held: 1 });
  assert.equal(limiter.pendingHeld("location"), 0);
  assert.throws(() => rateRule(10), /between/);
});

test("rate: a per-minute cap stops a burst", () => {
  let t = 0;
  const limiter = new RateLimiter(() => t);
  limiter.set("sensor", rateRule(0, 2));
  assert.equal(limiter.attempt("sensor").emit, true);
  t = 10;
  assert.equal(limiter.attempt("sensor").emit, true);
  t = 20;
  const capped = limiter.attempt("sensor");
  assert.equal(capped.emit, false);
  assert.equal(!capped.emit && capped.reason, "cap");
});

// РІвЂќР‚РІвЂќР‚ budget РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("budget: the free tier is real and a paid plan lifts it", () => {
  const b = new DailyBudget(() => T0);
  for (let i = 0; i < 365; i++) assert.equal(b.spend("location").allowed, true);
  const over = b.spend("location");
  assert.equal(over.allowed, false);
  assert.equal(over.allowed, false);
  assert.equal(over.left, 0);
  b.setPlan("pro");
  assert.equal(b.spend("location").allowed, true);
  b.setPlan("free");
  assert.equal(b.check("cameras").allowed, true);
  assert.match(limitText("free"), /365 locations/);
});

test("budget: the allowance turns over at midnight UTC", () => {
  let now = T0;
  const b = new DailyBudget(() => now);
  b.spend("exports");
  assert.equal(b.peek("exports").allowed, false);
  now = new Date(T0.getTime() + 86_400_000);
  assert.equal(b.snapshot().day, dayKey(now));
  assert.equal(b.peek("exports").allowed, true);
  assert.equal(b.snapshot().used.exports, 0);
});

test("budget: receipts verify, reject tampering and expire", () => {
  const r = signReceipt("s3cret", "pkt_1", T0, 1000);
  assert.deepEqual(verifyReceipt("s3cret", r, T0), { ok: true });
  assert.deepEqual(verifyReceipt("other", r, T0), { ok: false, reason: "signature" });
  assert.deepEqual(verifyReceipt("s3cret", r, new Date(T0.getTime() + 5000)), { ok: false, reason: "expired" });
  assert.deepEqual(verifyReceipt("s3cret", { payload: "{}", sig: "00" }, T0), { ok: false, reason: "malformed" });
});

// РІвЂќР‚РІвЂќР‚ catchers and drops РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("catchers: idle low battery intercepts, ordinary mail only flags", () => {
  const hit = matchCatcher(BUILTIN_CATCHERS, { source: "location", payload: { batteryPct: 10, speedMps: 0.1 }, owner: "o", product: "veil" });
  assert.equal(hit?.verdict, "intercept");
  const quiet = matchCatcher(BUILTIN_CATCHERS, { source: "mail_metadata", payload: { hasAttachment: false, recipientCount: 1 }, owner: "o", product: "spectre" });
  assert.equal(quiet?.verdict, "flag");
  assert.equal(matchCatcher([], { source: "sensor", payload: {}, owner: "o", product: "eon" }), undefined);
  const throwing = catcher({ id: "boom", sources: ["sensor"], verdict: "pass", reason: "x", test: () => { throw new Error("x"); } });
  assert.equal(matchCatcher([throwing], { source: "sensor", payload: {}, owner: "o", product: "eon" }), undefined);
});

test("drops: the ring is bounded and explains the last reason", () => {
  const log = new DropLog(3);
  for (let i = 0; i < 5; i++) log.record({ owner: "o", product: "veil", source: "location", reason: i === 4 ? "quality" : "rate_limited", detail: String(i) });
  assert.equal(log.list("o").length, 3);
  assert.equal(log.explain("o", "location")?.reason, "quality");
  assert.deepEqual(log.counts("o"), { rate_limited: 2, quality: 1 });
});

// РІвЂќР‚РІвЂќР‚ collection end to end РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("collect: a good capture becomes a redacted, quantified packet", async () => {
  const { coll, transport } = await rig();
  const r = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.match(r.packet.id, /^hrv_/);
  assert.equal(r.packet.product, "veil");
  assert.ok(r.packet.quality > 0.5);
  assert.ok(r.packet.expiresAt.startsWith("2027-"));
  assert.equal(r.packet.consentId, "cns_cid:alice_veil");
  assert.equal(transport.count("browser_vitals"), 1);
  // Routing keys are not payload.
  const keys = Object.keys(r.packet.payload);
  assert.ok(!keys.includes("source") && !keys.includes("observedAt"), keys.join(","));
  // A contact detail inside a declared field is redacted and reported.
  const flagged = await rig();
  const f = await flagged.coll.collect({ source: "browser_vitals", ...veilVitals, connection: "4g bob@corp.io" });
  assert.ok(f.ok && f.packet.payload.connection === "4g [email]");
  assert.ok(f.ok && f.packet.redactions.some((x) => x.kind === "email"));
});

test("collect: an unowned source is refused", async () => {
  const { coll } = await rig("veil");
  const r = await coll.collect({ source: "sensor", kind: "lux", value: 300, unit: "lx" });
  assert.equal(!r.ok && r.reason, "not_owned");
  assert.equal((await coll.collect({ source: "nope" })).ok, false);
});

test("collect: precision is masked by default and unmasked on request", async () => {
  const { coll } = await rig("veil");
  const masked = await coll.collect({ source: "location", lat: 51.5074, lon: -0.1278, geohash: "gcpvj0duq6", plus: "9C3XGV+PQ" });
  assert.equal(masked.ok, true);
  if (masked.ok) {
    assert.equal(masked.packet.payload.lat, "[precise]");
    assert.equal(masked.packet.payload.geohash, "gcpvj");
    const open = await rig("veil");
    open.coll["maskPrecise"];
    const raw = wire({ product: "veil", owner: "cid:alice", consent: ledgerStore(open.consent), transport: open.transport, now: open.c.now, maskPrecise: false, policy: { rate: { location: 0 } } });
    const plain = await raw.collect({ source: "location", lat: 51.5074, lon: -0.1278 });
    assert.equal(plain.ok && plain.packet.payload.lat, 51.5074);
  }
});

test("collect: quality below the policy floor is dropped", async () => {
  const consent = new ConsentLedger();
  consent.grant({ owner: "cid:alice", product: "eidetic", now: T0, scopes: [...BASE_SCOPES, "mail_metadata"] });
  const later = new Date(T0.getTime() + 3_600_000);
  const coll = wire({ product: "eidetic", owner: "cid:alice", consent: ledgerStore(consent), transport: new SinkTransport(), now: () => later });
  const r = await coll.collect({ source: "mail_metadata", direction: "in", observedAt: T0.toISOString() });
  assert.equal(!r.ok && r.reason, "quality");
  assert.match(!r.ok ? r.detail : "", /below/);
});

test("collect: the daily location allowance drops the over-limit fix", async () => {
  const { coll, c } = await rig("veil");
  const budget = new DailyBudget(c.now);
  const tight = wire({ product: "veil", owner: "cid:alice", consent: ledgerStore(coll["consent"] as ConsentLedger), transport: new SinkTransport(), now: c.now, dayBudget: budget, policy: { rate: { location: 0 } } });
  for (let i = 0; i < 365; i++) budget.spend("location");
  const r = await tight.collect({ source: "location", lat: 51.5, lon: -0.12 });
  assert.equal(!r.ok && r.reason, "budget");
  tight.purchase("location");
  c.bump(1000);
  assert.equal((await tight.collect({ source: "location", lat: 51.6, lon: -0.12 })).ok, true);
});

test("collect: a source switched off is dropped until switched on", async () => {
  const { coll } = await rig("veil");
  coll.off_("browser_vitals");
  const off = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.equal(!off.ok && off.reason, "source_off");
  coll.on("browser_vitals");
  assert.equal((await coll.collect({ source: "browser_vitals", ...veilVitals })).ok, true);
});

test("collect: stats count what was accepted and dropped, and the drop log explains", async () => {
  const { coll } = await rig("veil");
  await coll.collect({ source: "browser_vitals", ...veilVitals });
  await coll.collect({ source: "sensor" });
  const s = coll.stats();
  assert.equal(s.accepted, 1);
  assert.equal(s.dropped, 1);
  assert.equal(s.bySource.browser_vitals, 1);
  assert.equal(coll.drops_()[0].reason, "not_owned");
});

// РІвЂќР‚РІвЂќР‚ silo, licensing, provenance РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("silo: keeping needs store and the source scope; the cap evicts oldest", async () => {
  const { coll } = await rig("veil");
  const r = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.ok(r.ok);
  if (!r.ok) return;
  const kept = await coll.keep(r.packet);
  assert.equal(kept.ok, true);

  // A consent without `store` may still capture, but cannot keep.
  const noStore = new ConsentLedger();
  noStore.grant({ owner: "cid:alice", product: "veil", now: T0, scopes: [ ...SOURCE_SCOPES, "location" ] });
  const issued = noStore.get("cid:alice", "veil")!;
  const noStoreGrant = { ...issued, scopes: issued.scopes.filter((x) => x !== "store") };
  const bare = wire({ product: "veil", owner: "cid:alice", consent: { get: () => noStoreGrant }, transport: new SinkTransport(), now: () => T0, silo: new PersonalSilo() });
  const p2 = await bare.collect({ source: "browser_vitals", ...veilVitals });
  assert.ok(p2.ok);
  if (!p2.ok) return;
  const refused = await bare.keep(p2.packet);
  assert.equal(refused.ok, false, noStoreGrant.scopes.join(","));

  const tiny = new PersonalSilo(1100);
  const small = wire({ product: "veil", owner: "cid:alice", consent: ledgerStore(noStore), transport: new SinkTransport(), silo: tiny, policy: { rate: { browser_vitals: 0 }, minQuality: 0 } });
  const first = await small.collect({ source: "browser_vitals", ...veilVitals, observedAt: "2026-12-01T00:00:00Z" });
  assert.ok(first.ok);
  if (!first.ok) return;
  assert.equal((await small.keep(first.packet)).ok, true);
  const second = await small.collect({ source: "browser_vitals", ...veilVitals, tabCount: 9, observedAt: "2026-12-04T00:00:00Z" });
  if (!second.ok) return assert.fail("second capture dropped");
  assert.equal((await small.keep(second.packet)).ok, true);
  // A sealed entry is over 550 bytes of JSON; each fits in 1100 but two do not: the oldest one went.
  assert.equal(tiny.count("cid:alice"), 1);
  assert.equal(tiny.get("cid:alice", second.packet.id)?.id, second.packet.id);
  assert.equal(tiny.get("cid:alice", first.packet.id), undefined);
  assert.ok(tiny.pressure("cid:alice") > 0);
  assert.equal(tiny.remove("cid:alice", second.packet.id), true);
  assert.equal(tiny.count("cid:alice"), 0);
});

test("licensing: uses need their scope, and a foreign licensee needs export", async () => {
  const client = new ConsentLedger();
  client.grant({ owner: "cid:alice", product: "veil", now: T0, scopes: ["browser_vitals"] });
  const coll = wire({ product: "veil", owner: "cid:alice", consent: ledgerStore(client), transport: new SinkTransport(), now: () => T0 });
  const r = await coll.collect({ source: "browser_vitals", ...veilVitals });
  if (!r.ok) return assert.fail("no packet");

  const foreign = await coll.licensePacket(r.packet, "cid:broker", "CDAT-commercial-1y", ["commercial_model"]);
  assert.equal(!foreign.ok && foreign.reason, "export");
  const self = await coll.licensePacket(r.packet, "cid:alice", "CDAT-research-1y", ["research"]);
  assert.equal(self.ok, true, self.ok ? "" : self.reason);
  const badTerms = await coll.licensePacket(r.packet, "cid:alice", "nonsense", ["research"]);
  assert.equal(!badTerms.ok && badTerms.reason, "terms");
  const badUse = await coll.licensePacket(r.packet, "cid:alice", "CDAT-research-1y", ["telepathy"]);
  assert.equal(!badUse.ok && badUse.reason, "uses");

  // With `export` the licence may go to someone else.
  client.grant({ owner: "cid:alice", product: "veil", now: T0, scopes: ["export"] });
  const exported = await coll.licensePacket(r.packet, "cid:broker", "CDAT-commercial-1y", ["commercial_model"]);
  assert.equal(exported.ok, true, exported.ok ? "" : exported.reason);

  if (self.ok) {
    const w = coll.withdraw(self.licence);
    assert.ok(w.licence.withdrawnAt);
    assert.equal(w.permittedUses.indexOf("research") < 0, true, w.permittedUses.length + " uses");
  }
});

test("licensing: a hard policy needs the source scope itself", async () => {
  const consent = new ConsentLedger();
  consent.grant({ owner: "cid:alice", product: "eidetic", now: T0, scopes: ["capture", "store", "license", "export"] });
  const coll = wire({ product: "eidetic", owner: "cid:alice", consent: ledgerStore(consent), transport: new SinkTransport(), now: () => T0 });
  const p = await coll.collect({ source: "mail_metadata", direction: "in", senderDomain: "a.com", recipientCount: 2, sizeBytes: 10, subjectChars: 5, hasAttachment: false });
  assert.equal(!p.ok && p.reason, "scope_missing");
});

test("provenance: recorded under a ledger and verifiable", async () => {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const { coll } = await rig("veil");
  const r = await coll.collect({ source: "browser_vitals", ...veilVitals });
  if (!r.ok) return assert.fail("no packet");
  const coll2 = wire({ product: "veil", owner: "cid:alice", consent: ledgerStore(coll["consent"] as ConsentLedger), transport: new SinkTransport(), ledger, signer });
  const rec = await coll2.recordProvenance(r.packet);
  assert.match(rec.provenanceRef ?? "", /^[0-9a-f]{64}$/);
  const entries = await ledger.entries();
  assert.equal(entries[0].product, "veil");
  assert.equal(entries[0].payload.source, "browser_vitals");
  const noLedger = wire({ product: "veil", owner: "cid:alice", consent: ledgerStore(new ConsentLedger()), transport: new SinkTransport() });
  await assert.rejects(() => noLedger.recordProvenance(r.packet), /no ledger/);
});

// РІвЂќР‚РІвЂќР‚ survivor, coach РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("survivors: coverage wins, the cap is respected and ties are stable", () => {
  const cand = [
    { id: "a", categories: ["street"], source: "media", quality: 0.9, bytes: 100, capturedAt: "2026-12-01T00:00:00Z" },
    { id: "b", categories: ["street"], source: "media", quality: 0.9, bytes: 100, capturedAt: "2026-12-01T00:00:00Z" },
    { id: "c", categories: ["night"], source: "media", quality: 0.2, bytes: 100, capturedAt: "2026-12-01T00:00:00Z" },
  ];
  const plan = selectSurvivors(cand, { target: { street: 1, night: 1 } }, 200);
  assert.deepEqual(plan.keep.sort(), ["a", "c"]);
  assert.deepEqual(plan.drop, ["b"]);
  assert.match(plan.reasons.a, /covers target street/);
  assert.equal(plan.bytes, 200);
  const twice = selectSurvivors(cand, { target: { street: 1 } }, 200);
  assert.deepEqual(selectSurvivors(cand, { target: { street: 1 } }, 200).keep, twice.keep);
  assert.equal(coverage([cand[0]], { target: { street: 1, night: 1 } }), 0.5);
  assert.throws(() => selectSurvivors([cand[0], cand[0]], { target: {} }, 10), /duplicate/);
});

test("coach: shortfalls become advice", () => {
  const packets = [
    { source: "media" as const, quality: 0.9, capturedAt: "2026-12-05T00:00:00Z", categories: ["street"] },
  ];
  const advice = coach(packets, { target: { media: 5, street: 5 } }, T0);
  assert.ok(advice.some((a) => a.kind === "more" && a.key === "media"));
  assert.ok(advice.some((a) => a.kind === "more" && a.key === "street"));
  assert.equal(advice[0].priority >= advice[advice.length - 1].priority, true);
  assert.equal(advice.some((a) => a.kind === "recency"), false);
  const stale = [{ source: "media" as const, quality: 0.9, capturedAt: "2026-11-20T00:00:00Z" }];
  assert.ok(coach(stale, { target: {} }, T0).some((a) => a.kind === "recency"));
  assert.equal(profileCoverage(packets, { target: { street: 5 } }), 0.2);
  const single = [{ source: "media" as const, quality: 0.9, capturedAt: "2026-12-05T00:00:00Z", categories: ["street"] }];
  assert.equal(profileCoverage(single, { target: { street: 5 } }), 0.2);
  assert.deepEqual(profileCoverage(packets, { target: {} }), 1);
});

// РІвЂќР‚РІвЂќР‚ policy and registry РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("policy: validation and the full registry", () => {
  const ok = { selfServe: false, licence: "standard" as const, rate: {} };
  assert.throws(() => policy({ product: "", display: "x", sources: ["sensor"], rate: {}, selfServe: false, licence: "standard" }), /product/);
  assert.throws(() => policy({ product: "p", display: "P", sources: [], ...ok }), /no sources/);
  assert.throws(() => policy({ product: "p", display: "P", ...ok, sources: ["sensor", "sensor"] }), /twice/);
  assert.throws(() => policy({ product: "p", display: "P", ...ok, sources: ["sensor"], minQuality: 2 }), /minQuality/);
  assert.throws(() => policy({ product: "p", display: "P", ...ok, sources: ["sensor"], rate: { sensor: -1 } }), /rate/);
  assert.throws(() => policy({ product: "p", display: "P", ...ok, sources: ["sensor"], retentionDays: 0 }), /retentionDays/);
  const soft = policy({ product: "p", display: "P", ...ok, sources: ["sensor"] });
  assert.equal(soft.minQuality > 0, true);
  assert.equal(soft.selfServe, false);
  assert.equal(activeSources(soft).length, 1);
  assert.ok(Object.keys(POLICIES).length >= 14);
  assert.equal(POLICIES.eon.military, true);
  assert.equal(POLICIES.eidetic.licence, "hard");
  for (const p of Object.values(POLICIES)) for (const s of p.sources) assert.ok(SOURCES[s], `${p.product}/${s}`);
});

// РІвЂќР‚РІвЂќР‚ pointer clock РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("pointer clock: between 03:00 and 05:00 local the clock steps back six hours", () => {
  assert.equal(zoneOffsetMinutes("UTC", T0), 0);
  assert.equal(zoneOffsetMinutes("America/New_York", new Date("2026-01-15T12:00:00Z")), -300);
  assert.equal(zoneOffsetMinutes("America/New_York", new Date("2026-07-15T12:00:00Z")), -240);
  const three = new Date("2026-12-05T03:30:00Z");
  assert.equal(pointerNow(three, "UTC").toISOString(), "2026-12-04T21:30:00.000Z");
  const five = new Date("2026-12-05T05:00:00Z");
  assert.equal(pointerNow(five, "UTC").toISOString(), "2026-12-05T05:00:00.000Z");
  const { coll } = { coll: null };
  void coll;
});

test("collect: a pointer age makes the observation older and planned", async () => {
  const consent = new ConsentLedger();
  consent.grant({ owner: "cid:alice", product: "eon", now: T0, scopes: [...BASE_SCOPES, "sensor"] });
  const coll = wire({ product: "eon", owner: "cid:alice", consent: ledgerStore(consent), transport: new SinkTransport(), now: () => T0, pointerAgeMs: 30_000 });
  const r = await coll.collect({ source: "sensor", kind: "celsius", value: 21, unit: "C" });
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.packet.observedAt, "2026-12-05T09:59:30.000Z");
  assert.ok(coll.qualityReport({ source: "sensor", payload: { kind: "celsius", value: 21, unit: "C" } }).score > 0.5);
});

// РІвЂќР‚РІвЂќР‚ products, monitor, transports РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("products: every head wires its own policy and refuses other sources", async () => {
  assert.equal(Object.keys(WIRE).length, 14);
  const { coll } = await rig("eon");
  assert.equal(coll.owns("sensor"), true);
  assert.equal(coll.owns("mail_metadata"), false);
  const mail = await coll.collect({ source: "mail_metadata", direction: "in" });
  assert.equal(!mail.ok && mail.reason, "not_owned");
  assert.ok(coll.isLocating("location"));
  assert.equal(wireAny("veil", "cid:x", new SinkTransport(), { consent: new ConsentLedger() }).product, "veil");
  assert.throws(() => wire({ product: "nope", owner: "o", consent: new ConsentLedger(), transport: new SinkTransport() }), /Unknown/);
  assert.throws(() => wire({ product: "veil", owner: " ", consent: new ConsentLedger(), transport: new SinkTransport() }), /owner/);
});

test("monitor: one consent ledger serves every owner and product", async () => {
  const clock = { t: T0.getTime() };
  const m = new Monitor({ now: () => new Date(clock.t) });
  assert.equal((await m.capture("veil", "cid:bob", { source: "browser_vitals", ...veilVitals })).ok, false);
  m.grant({ owner: "cid:bob", product: "veil", now: T0, scopes: [...BASE_SCOPES, "browser_vitals"] });
  const r = await m.capture("veil", "cid:bob", { source: "browser_vitals", ...veilVitals });
  assert.equal(r.ok, true);
  assert.equal(m.collector("veil", "cid:bob"), m.collector("veil", "cid:bob"));
  const scoped = m.scoped("veil", "cid:bob");
  clock.t += 60_000;
  assert.equal((await scoped.capture({ source: "browser_vitals", ...veilVitals })).ok, true);
  assert.equal(scoped.stats().accepted >= 1, true);
  assert.equal(typeof scoped.flush, "function");
  await m.flush();
  assert.equal(m.consent.forOwner("cid:bob").length, 1);
  assert.equal(m.withdrawConsent("cid:bob", "veil"), true);
  assert.equal(m.pause("cid:bob", "veil"), true);
  assert.equal(m.resume("cid:bob", "veil"), true);
});

test("transport: an http push retries then rejects, a 4xx is permanent", async () => {
  let calls = 0;
  const flaky = new HttpTransport({ baseUrl: "http://127.0.0.1:1", token: "t", attempts: 2, sleep: async () => {}, fetch: async () => { calls++; return { status: 503, json: async () => ({}) }; } });
  const { coll } = await rig();
  const p = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.ok(p.ok);
  const bad = await flaky.send(p.ok ? [p.packet] : []);
  assert.equal(calls, 2);
  assert.equal(bad.rejects[0].kind, "rate_limited");
  assert.equal(bad.rejects[0].kind === "rate_limited" ? "unreachable" : "", "unreachable");
  const denied = new HttpTransport({ baseUrl: "http://127.0.0.1:1", token: "t", sleep: async () => {}, fetch: async () => ({ status: 401, json: async () => ({}) }) });
  assert.equal((await denied.send(p.ok ? [p.packet] : [])).rejects[0].detail, "HTTP 401");
  assert.throws(() => new HttpTransport({ baseUrl: "ftp://x", token: "t" }), /http/);
});

test("outbox: transient misses stay queued, permanent rejects leave", async () => {
  const { coll } = await rig();
  const p = await coll.collect({ source: "browser_vitals", ...veilVitals });
  assert.ok(p.ok);
  let mode: "down" | "up" = "down";
  const transport = { send: async (pkts: readonly { id: string }[]) => (mode === "down" ? { ok: [], rejects: pkts.map((x) => ({ packetId: x.id, kind: "unreachable" as const, detail: "down" })) } : { ok: pkts.map((x) => x.id), rejects: [] }) };
  const box = new Outbox(transport);
  box.enqueue(p.ok ? [p.packet] : []);
  assert.equal((await box.drain()).length, 0);
  assert.equal(box.size, 1);
  mode = "up";
  await box.drain();
  assert.equal(box.size, 0);
});

// РІвЂќР‚РІвЂќР‚ persistence, vitals, account registry РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚РІвЂќР‚

test("persist: state round-trips through a file and bad JSON is rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "hrvst-"));
  const file = join(dir, "state.json");
  const consent = new ConsentLedger();
  consent.grant({ owner: "cid:a", product: "veil", now: T0 });
  saveState(file, { consents: consent.export(), accounts: [], silo: [], version: 1 });
  const back = loadState(file)!;
  assert.equal(back?.consents.length, 1);
  assert.equal(back?.consents[0].owner, "cid:a");
  assert.equal(loadState(join(dir, "nope.json")), null);
  writeFileSync(file, "{not json");
  assert.throws(() => loadState(file), /state file/);
  assert.equal(readFileSync(file, "utf8"), "{not json");
});

test("account registry: revocation and staleness stop collection", () => {
  const reg = new AccountRegistry();
  const a = reg.connect({ provider: "spectre", owner: "cid:a", sources: ["mail_metadata"], now: T0 });
  assert.equal(reg.usable("cid:a", "mail_metadata").length, 1);
  const stale = reg.sweep(new Date(T0.getTime() + STALE_AFTER_MS + 1));
  assert.equal(stale[0].state, "stale");
  assert.equal(reg.usable("cid:a", "mail_metadata").length, 0);
  reg.check(a.id, T0);
  assert.equal(reg.usable("cid:a", "mail_metadata").length, 1);
  assert.equal(reg.revoke(a.id), true);
  assert.equal(reg.usable("cid:a", "mail_metadata").length, 0);
  assert.throws(() => reg.connect({ provider: "hrvst", owner: "x", sources: [], now: T0 }), /source/);
});

test("vitals: a snapshot file is read, bounds checked and ingested for a consented owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hrvst-vitals-"));
  const base = join(dir, "v.json");
  writeFileSync(vitalsPath(base), JSON.stringify({ tabCount: 4, visibleTabs: 1, heapMb: 50 }));
  assert.equal(readVitalsFile(base)?.tabCount, 4);
  assert.equal(readVitalsFile(join(dir, "none.json")), null);
  writeFileSync(vitalsPath(base), JSON.stringify({ tabCount: 4, batteryPct: 140 }));
  assert.equal(readVitalsFile(base), null);
  writeFileSync(vitalsPath(base), JSON.stringify({ tabCount: 4, visibleTabs: 1 }));
  writeFileSync(liveMarker(base), "1");
  const tick = { t: T0.getTime() };
  const monitor = new Monitor({ now: () => new Date(tick.t) });
  monitor.grant({ owner: "cid:v", product: "veil", now: T0, scopes: [...BASE_SCOPES, "browser_vitals"] });
  const r = await ingestVitalsFile(monitor, base, "cid:v");
  assert.equal(r?.ok, true);
  // A reading of the same shape inside the rate window is dropped, not pushed again.
  const again = await ingestVitalsFile(monitor, base, "cid:v");
  assert.equal(again?.ok, false);
  assert.equal(!again?.ok && again.reason, "rate_limited");
  clearVitals(base);
  assert.equal(await ingestVitalsFile(monitor, base, "cid:v"), null);
  assert.equal(existsSync(liveMarker(base)), false);
  assert.throws(() => password(4), /length/);
  assert.equal(password(24).length, 24);
});

test("collector exposes usage rows and plan limits", async () => {
  const { coll } = await rig("veil");
  await coll.collect({ source: "browser_vitals", ...veilVitals });
  const usage = coll.usage();
  assert.ok(usage.telemetry.used >= 1);
  assert.equal(coll.plan(), "free");
  coll.setPlan("pro");
  assert.equal(coll.limits().cameras, Infinity);
  assert.equal(coll.budget("cameras").allowed, true);
  assert.equal(typeof Collector, "function");
  assert.equal(typeof vaultPath, "function");
});

import { vaultPath } from "./persist.ts";
import { password } from "./collect.ts";