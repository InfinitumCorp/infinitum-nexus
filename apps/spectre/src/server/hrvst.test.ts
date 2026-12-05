import { test } from "node:test";
import assert from "node:assert/strict";
import { api, coverage, militaryProducts, PRODUCT_HEADS } from "@infinitum/hrvst";
import { target, captureClosedDeal } from "../server/hrvst-routes.ts";

const T0 = new Date("2026-12-05T10:00:00Z");
const clock = () => T0;

/** Open a window on a fixed clock, the way the routes do. */
function win(owner = "cid:crm") {
  const t = { ...target(owner), clock };
  api.open(t);
  return t;
}

test("spectre: opening a window grants this product's sources and nobody else's", async () => {
  const t = win("cid:blank");
  const grant = api.consentState(t);
  assert.equal(grant.granted, true);
  for (const source of ["mail_metadata", "app_activity", "location"]) assert.equal(grant.scopes.includes(source), true, source);
  assert.equal(grant.scopes.includes("browser_vitals"), false);
  // A source another product owns is refused even when the product is consented.
  const wrong = await api.vitals(t, { tabCount: 3, visibleTabs: 1 });
  assert.equal(wrong.kind, "dropped");
  await api.close(t);
});

test("spectre: consent, capture and a receipt", async () => {
  const t = win("cid:crm2");
  const grant = api.get(t).consent();
  assert.equal(grant.scopes.includes("mail_metadata"), true);
  const c = await api.mail(t, "in", "acme.com", 2, 900);
  assert.equal(c.kind, "accepted");
  assert.match(c.code, /^[A-Z0-9]{4}$/);
  assert.equal(api.receipts(t).length, 1);
  assert.equal(api.consentState(t).granted, true);
  await api.close(t);
});

test("spectre: pause, resume and withdraw with notes", async () => {
  const t = win("cid:crm3");
  api.get(t).consent();
  api.flip(t, "mail_metadata", false);
  assert.ok(api.notes(t).some((n) => n.includes("mail_metadata is switched off")));
  api.flip(t, "mail_metadata", true);
  api.pauseAll(t);
  assert.ok(api.notes(t).some((n) => n.includes("paused")));
  api.resumeAll(t);
  assert.equal(api.withdraw_(t), true);
  assert.equal(api.consentState(t).granted, false);
  await api.close(t);
});

test("spectre: a closed deal lands as a pipeline packet with no company name", async () => {
  const t = win("cid:crm4");
  // A closed deal is captured through the collector directly: the CRM route only captures when a
  // window is already open, and capture goes by packet id, not by listing.
  await captureClosedDeal(t.owner, undefined, { workspaceId: "ws_1", industry: "logistics", stage: "won", valueUsd: 9000, cycleDays: 12, won: true });
  assert.equal(api.counts_(t).app_activity, 1);
  const packets = api.list_(t);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].payload.outcome, "won");
  assert.equal(packets[0].payload.industry, "logistics");
  assert.equal(JSON.stringify(packets[0].payload).includes("Acme"), false);
  assert.equal(packets[0].source, "app_activity");
  await api.close(t);
});

test("spectre: a deal close without consent does not throw", async () => {
  const t = win("cid:crm5");
  await assert.doesNotReject(() => captureClosedDeal(t.owner, undefined, { workspaceId: "ws_2", won: false }));
  await api.close(t);
});

test("spectre: keep, licence and release a packet", async () => {
  const t = win("cid:crm6");
  api.get(t).consent();
  const c = await api.mail(t, "out", "acme.com", 1, 800);
  assert.equal(c.kind, "accepted");
  const packets = api.list_(t);
  const id = packets[0].id;
  assert.equal(await api.keep_(t, id), true);
  const lic = await api.license_(t, id, "cid:crm6", "CDAT-research-1y", ["research"]);
  assert.equal((lic as { ok: boolean }).ok, true);
  assert.equal(api.release_(t, id), true);
  assert.equal(api.report_(t).advice.length >= 0, true);
  await api.close(t);
});

test("spectre: a licence for someone else needs the export scope", async () => {
  const t = win("cid:crm7");
  api.get(t).consent();
  const c = await api.mail(t, "in", "acme.com", 3, 700);
  assert.equal(c.kind, "accepted");
  const id = api.list_(t)[0].id;
  const foreign = await api.license_(t, id, "cid:broker", "CDAT-research-1y", ["research"]);
  assert.equal((foreign as { ok: boolean }).ok, false);
  api.get(t).consent("spectre", ["mail_metadata", "app_activity", "location", "export"]);
  const again = await api.license_(t, id, "cid:broker", "CDAT-research-1y", ["research"]);
  assert.equal((again as { ok: boolean }).ok, true);
  await api.close(t);
});

test("spectre: the product is wired and not military", () => {
  assert.equal(Object.prototype.hasOwnProperty.call(PRODUCT_HEADS, "spectre"), true);
  assert.equal(militaryProducts().includes("spectre"), false);
  const row = coverage().filter((r) => r.product === "spectre")[0];
  assert.equal(row.wired, true);
});
