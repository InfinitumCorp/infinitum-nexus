import { test } from "node:test";
import assert from "node:assert/strict";
import { DataExchange } from "./index.ts";
import { createCollectors } from "./collectors.ts";
import { blockedReason, emptySupply, offerText, offerUses, type SupplySource } from "./supply.ts";
import { SOURCE_IDS, createPacket } from "@infinitum/hrvst";

const T0 = new Date("2026-12-05T10:00:00Z");

function catalogue(owner: string) {
  return [
    { ...createPacket(owner, "application/json", "h1"), id: "p1", source: "app_activity" as const, permittedUses: ["research" as const, "public_stats" as const], byteSize: 120 },
    { ...createPacket(owner, "application/json", "h2"), id: "p2", source: "app_activity" as const, permittedUses: ["research" as const, "public_stats" as const], byteSize: 80 },
  ];
}

/** A supply source that hands each collector its own product's packets. */
function source(): SupplySource {
  return (cid) => ({ product: "scalus", catalogue: catalogue(cid), scopes: ["capture", "store", "license", "train", "export", ...SOURCE_IDS] });
}

test("supply: the prose names the real counts and sources", () => {
  const s = { product: "scalus" as const, catalogue: catalogue("cid:a"), scopes: ["license"] };
  assert.match(offerText(s, "Base"), /2 packets, 200 bytes, sources app_activity/);
  assert.deepEqual(offerUses(s), ["public_stats", "research"]);
  assert.equal(offerText(emptySupply("scalus"), "Base"), "Base — no listable packets yet");
});

test("supply: blocking reasons", () => {
  const s = { product: "scalus" as const, catalogue: catalogue("cid:a"), scopes: ["capture"] };
  assert.equal(blockedReason(s), "no_license_scope");
  assert.equal(blockedReason({ ...s, scopes: ["license"] }), undefined);
  assert.equal(blockedReason(emptySupply("scalus")), "no_packets");
});

test("supply: a collector with a supply lists a verified dataset", async () => {
  const dx = new DataExchange();
  // `createCollectors` starts with SCALVS, so the grant goes to that product.
  await dx.consent.grant({ cid: "cid:o", product: "scalus", scopes: ["research"], purpose: "data_licensing" });
  const [collector] = createCollectors(dx, source());
  const result = await collector.collect("cid:o");
  assert.ok(result.datasetId, JSON.stringify(result));
  const ds = dx.catalog.get(result.datasetId!)!;
  assert.match(ds.description, /2 packets/);
  assert.equal(dx.listForSale().length, 1);
});

test("supply: without a licence scope the collector says why it skipped", async () => {
  const dx = new DataExchange();
  // `createCollectors` starts with SCALVS, so the grant goes to that product.
  await dx.consent.grant({ cid: "cid:o", product: "scalus", scopes: ["research"], purpose: "data_licensing" });
  const noLicense: SupplySource = (cid) => ({ product: "scalus", catalogue: catalogue(cid), scopes: ["capture", "app_activity"] });
  const [collector] = createCollectors(dx, noLicense);
  assert.deepEqual(await collector.collect("cid:o"), { skippedReason: "no_license_scope" });
});

test("supply: an empty catalogue skips instead of listing a shell", async () => {
  const dx = new DataExchange();
  // `createCollectors` starts with SCALVS, so the grant goes to that product.
  await dx.consent.grant({ cid: "cid:o", product: "scalus", scopes: ["research"], purpose: "data_licensing" });
  const empty: SupplySource = (cid) => ({ product: "scalus", catalogue: [], scopes: ["license"] });
  const [collector] = createCollectors(dx, empty);
  const r = await collector.collect("cid:o");
  assert.equal(r.skippedReason, "no_packets");
  assert.equal(dx.catalog.list().length, 0);
});

test("supply: consent still comes first, with or without a catalogue", async () => {
  const dx = new DataExchange();
  const [collector] = createCollectors(dx, source());
  assert.deepEqual(await collector.collect("cid:o"), { skippedReason: "consent_required" });
});

test("supply: uses come from the packets, so a use nobody permits is left out", async () => {
  const dx = new DataExchange();
  // `createCollectors` starts with SCALVS, so the grant goes to that product.
  await dx.consent.grant({ cid: "cid:o", product: "scalus", scopes: ["research"], purpose: "data_licensing" });
  const narrow: SupplySource = (cid) => ({ product: "scalus", catalogue: [{ ...catalogue(cid)[0], permittedUses: ["public_stats"] }], scopes: ["license", "app_activity"] });
  const [collector] = createCollectors(dx, narrow);
  const r = await collector.collect("cid:o");
  assert.ok(r.datasetId);
  assert.equal(dx.catalog.get(r.datasetId!)!.description.includes("research"), false);
});
