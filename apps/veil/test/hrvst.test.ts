import { test } from "node:test";
import assert from "node:assert/strict";
import { Sidebar } from "../server/hrvst.ts";
import { ConsentLedger, ledgerStore, SinkTransport } from "@infinitum/hrvst";
import { captureSignal, grade, summary, scoreBatch } from "../../../packages/metatron/src/hrvst.ts";
import { recordPath, inVault } from "../../../packages/cumulus/src/hrvst.ts";

const T0 = new Date("2026-12-05T10:00:00Z");

function target(product: string, owner = "cid:o") {
  const ledger = new ConsentLedger();
  ledger.grant({ owner, product, now: T0, scopes: ["browser_vitals", "location", "forecast_feature", "app_activity", "media"] });
  const transport = new SinkTransport();
  return { owner, product, transport, consent: ledgerStore(ledger), now: () => T0 };
}

test("veil sidebar: the first draw opens a window and reports the load", async () => {
  const t = target("veil");
  const side = new Sidebar({ owner: t.owner, transport: t.transport, consent: t.consent, now: t.now, minGapMs: 1_000 });
  assert.equal(side.isOpen, false);
  const r = await side.draw({ tabCount: 4, visibleTabs: 1, heapMb: 100, heapLimitMb: 1000 });
  assert.equal(side.isOpen, true);
  assert.equal(r.last?.ok, true);
  assert.equal(t.transport.count("browser_vitals"), 1);
});

test("veil sidebar: a redraw too soon is a quiet skip", async () => {
  const t = target("veil");
  const side = new Sidebar({ owner: t.owner, transport: t.transport, consent: t.consent, now: t.now, minGapMs: 60_000 });
  await side.draw({ tabCount: 1, visibleTabs: 1 });
  const again = await side.draw({ tabCount: 2, visibleTabs: 1 });
  assert.equal(again.skipped, "too_soon");
  assert.equal(t.transport.count("browser_vitals"), 1);
  side.hide();
  assert.equal(side.isOpen, false);
  await side.draw({ tabCount: 3, visibleTabs: 1 });
  assert.equal(t.transport.count("browser_vitals"), 2);
});

test("veil sidebar: the footer glyph names the load", () => {
  assert.equal(Sidebar.glyph({ tabCount: 3 }).word, "calm");
  assert.equal(Sidebar.glyph({ tabCount: 20 }).word, "busy");
  assert.equal(Sidebar.glyph({ tabCount: 60 }).word, "strained");
  assert.equal(Sidebar.glyph({ tabCount: 1, heapMb: 900, heapLimitMb: 1000 }).word, "strained");
  assert.equal(Sidebar.glyph({ tabCount: 3 }).bar.length, 3);
});

test("metatron: a claim is recorded with its vector, and grading is per observation", async () => {
  const t = target("metatron");
  const r = await captureSignal(t, { model: "holt", target: "demand", horizon: 7, features: { trend: 0.2 }, predicted: 10 });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.packet.payload.target, "demand");
  assert.equal(grade(10, 11, 2).hit, true);
  assert.equal(grade(10, 20, 2).hit, false);
  assert.equal(grade(10, 20, 2).error, 10);
  assert.throws(() => grade(Number.NaN, 1, 1), /finite/);
});

test("metatron: the batch summary counts hits and the mean error", () => {
  const s = summary([{ hit: true, error: 1 }, { hit: false, error: 5 }]);
  assert.deepEqual(s, { n: 2, hits: 1, meanError: 3 });
  assert.deepEqual(summary([]), { n: 0, hits: 0, meanError: 0 });
  assert.equal(scoreBatch([1, null, 2], "demand").hitRate, 0.667);
});

test("cumulus: vault facts are recorded, paths shortened and mounts checked", async () => {
  const t = target("cumulus");
  const { captureVault } = await import("../../../packages/cumulus/src/hrvst.ts");
  const r = await captureVault({ owner: t.owner, transport: t.transport, consent: t.consent, now: t.now }, { path: "/photos/2026/q4/harbour", action: "version", version: 2 });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.packet.payload.action, "version");
  assert.equal(recordPath("/photos/2026/q4/harbour/"), "/…/2026/q4/harbour");
  assert.equal(recordPath("/a/b"), "/a/b");
  assert.equal(inVault("/me/photos/x.jpg", "/me"), true);
  assert.equal(inVault("/someone/photos/x.jpg", "/me"), false);
});
