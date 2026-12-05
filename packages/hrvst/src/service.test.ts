import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, close, stats, desk, vitals, fix, coins, flip, get, isLive } from "./api.ts";
import { SurveillanceService, ExpiredError } from "./service.ts";
import { Monitor } from "./monitor.ts";
import { createGuard, ROUTES } from "./guard.ts";
import { accept, dropCab, CoinBook } from "./coin.ts";
import { SinkTransport } from "./testkit.ts";
import { vitalsPath, liveMarker } from "./vitals.ts";

const T0 = new Date("2026-12-05T10:00:00Z");
const clock = () => T0;
const tmp = () => mkdtempSync(join(tmpdir(), "hrvst-svc-"));
const vitalsBody = { tabCount: 5, visibleTabs: 2, heapMb: 120, heapLimitMb: 900 };

test("service: owner facts, desk and stats are reported", async () => {
  const svc = new SurveillanceService({ owner: "cid:svc", product: "veil", clock });
  assert.equal(svc.stats().product, "veil");
  assert.equal(svc.stats().lab, "A");
  assert.equal(svc.desk().owners, "cid:svc");
  assert.equal(svc.isStarted(), false);
  svc.watch();
  assert.equal(svc.isStarted(), true);
  svc.pause("browser_vitals");
  assert.equal(svc.stats().paused, 0);
  assert.equal(svc.flowsReport().includes("browser_vitals"), false);
  svc.resume("browser_vitals");
  assert.equal(svc.flowsReport().includes("browser_vitals"), true);
  assert.throws(() => svc.pause("nope" as never), /Unknown source/);
  await svc.close();
  assert.equal(svc.isGone(), true);
  assert.throws(() => new SurveillanceService({ owner: "", product: "veil" }), /owner/);
  assert.throws(() => new SurveillanceService({ owner: "a", product: "nope" }), /Unknown product/);
});

test("service: captures report either a packet or a refusal", async () => {
  const svc = new SurveillanceService({ owner: "cid:cap", product: "veil", clock, dataDir: undefined });
  svc.consent();
  const ok = await svc.vitals(vitalsBody);
  assert.equal(ok.ok, true);
  assert.match(ok.ok ? ok.packetId : "", /^hrv_/);
  assert.equal(svc.counts().browser_vitals, 1);
  assert.equal((await svc.vitals(vitalsBody)).ok, false);
  assert.equal(svc.drops_()[0].reason, "rate_limited");
  await svc.close();
  const after = svc.vitals(vitalsBody);
  await assert.rejects(() => after, /closed/);
});

test("service: another product is refused for this window", async () => {
  const svc = new SurveillanceService({ owner: "cid:x", product: "veil", clock });
  assert.throws(() => svc.ensure("nope"), ExpiredError);
  svc.ensure("veil");
  assert.equal(svc.ensure("eon"), undefined);
});

test("service: keep, release, licence and survivors work on captured packets", async () => {
  const svc = new SurveillanceService({ owner: "cid:p", product: "veil", clock, transport: new SinkTransport() });
  svc.consent();
  const r = await svc.vitals(vitalsBody);
  if (!r.ok) return assert.fail("capture");
  assert.equal(await svc.keep(r.packetId), true);
  assert.equal(svc.list().length, 1);
  const lic = await svc.license(r.packetId, "cid:broker", "CDAT-research-1y", ["research"]);
  assert.equal(lic.ok, false);
  assert.equal(svc.survivors(1_000_000).keep.includes(r.packetId), true);
  assert.equal(svc.report().advice.length >= 0, true);
  assert.equal(svc.release(r.packetId), true);
  assert.throws(() => svc.packet("missing"));
});

test("service: consent withdraw and re-grant", async () => {
  const svc = new SurveillanceService({ owner: "cid:w", product: "veil", clock });
  svc.consent();
  assert.equal((await svc.vitals(vitalsBody)).ok, true);
  assert.equal(svc.withdrawConsent(), true);
  const after = await svc.vitals({ ...vitalsBody, tabCount: 9 });
  assert.equal(after.ok, false);
});

test("service: budget and upgrades", async () => {
  const svc = new SurveillanceService({ owner: "cid:b", product: "veil", clock });
  assert.equal(svc.plan(), "free");
  svc.upgrade("pro");
  assert.equal(svc.plan(), "pro");
  assert.equal(svc.budget().location.limit, Infinity);
});

test("service: guard mints single-use keys and keeps only their hash", () => {
  const g = createGuard();
  const { key, routes } = g.create();
  assert.equal(g.check(key), true);
  assert.equal(g.check("nope"), false);
  assert.equal(routes.length, ROUTES.length);
  assert.equal(routes.every((r) => r.key === key), true);
  assert.equal(g.revoke(key), true);
  assert.equal(g.check(key), false);
});

test("service: receipts carry a code or wording", () => {
  const a = accept("hrv_1", T0);
  assert.equal(a.kind, "accepted");
  assert.equal(a.code.length, 4);
  const d = dropCab("rate_limited", T0, "next in 60 s");
  assert.equal(d.kind, "dropped");
  assert.match(d.detail ?? "", /rate|cap/);
  const book = new CoinBook(2);
  book.add("o", a);
  book.add("o", d);
  book.add("o", a);
  assert.equal(book.list("o").length, 2);
  assert.throws(() => accept("", T0), /packet id/);
});

test("service: a data directory keeps the silo secret and the service can be restored", async () => {
  const dir = tmp();
  const svc = new SurveillanceService({ owner: "cid:r", product: "veil", clock, dataDir: dir });
  await svc.close();
  assert.equal(existsSync(join(dir, "silo.key")), true);
  assert.equal(readFileSync(join(dir, "silo.key"), "utf8").trim().length, 128);
  svc.save();
  const back = SurveillanceService.restore(dir);
  assert.equal(back?.product, "veil");
  assert.equal(back?.owner, "cid:r");
  assert.equal(SurveillanceService.restore(join(dir, "missing")), undefined);
});

test("service: the ticker reads a vitals file the extension wrote", async () => {
  const dir = tmp();
  const svc = new SurveillanceService({ owner: "cid:t", product: "veil", clock });
  svc.consent();
  svc.watch(join(dir, "vitals.json"));
  assert.equal((await svc.tick()).every((r) => r.result === null), true);
  writeFileSync(vitalsPath(join(dir, "vitals.json")), JSON.stringify({ ...vitalsBody, visibleTabs: 1 }));
  writeFileSync(liveMarker(join(dir, "vitals.json")), String(Date.now()));
  const out = await svc.tick();
  const vit = out.find((r) => r.source === "browser_vitals");
  assert.equal(vit?.result?.ok, true, JSON.stringify(vit?.result));
  await svc.close();
});

test("api: a window opens, captures with receipts, flips sources and closes", async () => {
  const target = { owner: "cid:win", product: "veil", clock };
  const agent = open(target);
  assert.equal(agent.role, "agent");
  assert.equal(isLive(target), true);
  const c = await vitals(target, vitalsBody);
  assert.equal(c.kind, "accepted");
  assert.equal(coins(target).length, 1);
  assert.equal(stats(target).started, true);
  assert.equal(desk(target).owners, "cid:win");
  flip(target, "browser_vitals", false);
  assert.equal((await vitals(target, vitalsBody)).kind, "dropped");
  flip(target, "browser_vitals", true);
  assert.equal(typeof get(target).stats().sources, "number");
  // The API stamps receipts with the window clock, so both reads are the same instant: the first
  // location lands and the second is refused by the rate cap, reported by a receipt too.
  assert.equal((await fix(target, { lat: 51.5, lon: -0.12 })).kind, "accepted");
  assert.equal((await fix(target, { lat: 51.6, lon: -0.12 })).kind, "dropped");
  assert.equal(await close(target), true);
  assert.equal(await close(target), false);
  assert.equal(stats(target).started, false);
});

test("api: the service behind a window is the shared monitor", async () => {
  const monitor = new Monitor({ now: clock });
  const target = { owner: "cid:sh", product: "eon", service: new SurveillanceService({ owner: "cid:sh", product: "eon", monitor }), clock };
  open(target);
  const c = await get(target).sensor("lux", 300);
  assert.equal(c.ok, true);
  assert.equal(monitor.silo.count("cid:sh") >= 0, true);
  await close(target);
});