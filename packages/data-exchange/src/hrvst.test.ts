import { test } from "node:test";
import assert from "node:assert/strict";
import { DataExchange, DATA_LICENSING } from "./index.ts";
import { createPacket, ConsentLedger } from "@infinitum/hrvst";
import { exclusion, gate, packageable, summary } from "./lifecycle.ts";
import { policyProduct, listable, excluded } from "./products.ts";

const T0 = new Date("2026-12-05T10:00:00Z");

function exchange() {
  return new DataExchange();
}

function packet(id: string, owner = "cid:owner", over: Partial<ReturnType<typeof createPacket>> = {}) {
  return { ...createPacket(owner, "application/json", `h_${id}`), id, source: "location" as const, permittedUses: ["public_stats" as const, "research" as const], byteSize: 100, ...over };
}

test("lifecycle: a withdrawn, expired or use-less packet cannot be packaged", () => {
  assert.equal(exclusion(packet("a"), T0), null);
  assert.equal(exclusion({ ...packet("b"), state: "withdrawn" }, T0), "withdrawn");
  assert.equal(exclusion({ ...packet("c"), expiresAt: "2020-01-01T00:00:00Z" }, T0), "expired");
  assert.equal(exclusion({ ...packet("d"), permittedUses: [] }, T0), "no use left");
  const rows = packageable([packet("e"), { ...packet("f"), state: "withdrawn" }], T0);
  assert.deepEqual(rows.map((r) => r.id), ["e"]);
});

test("lifecycle: the gate names the one thing to fix", async () => {
  const ex = exchange();
  const listing = { cid: "cid:owner", product: "veil", uses: ["research"] as const, sizeEstimate: 2 };
  assert.equal(gate(ex, { ...listing, uses: [...listing.uses] }, [packet("a")]).reason, "no_grant");
  await ex.consent.grant({ cid: "cid:owner", product: "veil", scopes: ["research"], purpose: DATA_LICENSING });
  assert.equal(gate(ex, { ...listing, uses: [...listing.uses] }, []).reason, "no_packets");
  assert.equal(gate(ex, { ...listing, uses: [] }, [packet("a")]).reason, "no_use");
  assert.equal(gate(ex, { ...listing, uses: ["synthetic_training"] }, [packet("a")]).reason, "no_use");
  assert.equal(gate(ex, { ...listing, uses: [...listing.uses] }, [packet("a")]).ok, true);
  assert.equal(gate(ex, { ...listing, uses: [...listing.uses], sizeEstimate: 0 }, [packet("a")]).reason, "size");
});

test("lifecycle: the summary tells a buyer what it holds", () => {
  const s = summary([packet("a"), { ...packet("b"), source: "sensor" as const }]);
  assert.equal(s.packets, 2);
  assert.equal(s.bytes, 200);
  assert.deepEqual(s.sources, ["location", "sensor"]);
  assert.deepEqual(s.uses, ["public_stats", "research"]);
});

test("offer: a granted catalogue packages with one licence per row", async () => {
  const ex = exchange();
  await ex.consent.grant({ cid: "cid:owner", product: "veil", scopes: ["research", "store"], purpose: DATA_LICENSING });
  const ledger = new ConsentLedger();
  ledger.grant({ owner: "cid:owner", product: "veil", scopes: ["location"] });
  const result = await ex.packageVerified({
    cid: "cid:owner",
    product: "veil",
    uses: ["research"],
    sizeEstimate: 2,
    title: "Walks",
    description: "Coarse fixes",
    schema: "geohash",
    licenseTerms: "CDAT-research-1y",
    priceUsd: 40,
    privacyLevel: "aggregated",
    catalogue: [packet("o1"), packet("o2")],
    scopes: ledger.get("cid:owner", "veil")!.scopes,
  });
  assert.equal(result.ok, true, result.ok ? "" : result.detail);
  if (!result.ok) return;
  assert.equal(result.licences.length, 2);
  assert.match(result.dataset.description, /2 packets/);
  assert.deepEqual(result.summary.uses, ["public_stats", "research"]);
  assert.equal(ex.catalog.list().length, 1);
});

test("offer: without the licence scope the offer is refused per packet", async () => {
  const ex = exchange();
  await ex.consent.grant({ cid: "cid:owner", product: "veil", scopes: ["research"], purpose: DATA_LICENSING });
  const bare = new ConsentLedger();
  bare.grant({ owner: "cid:owner", product: "veil", scopes: ["location"] });
  const refused = bare.get("cid:owner", "veil")!;
  const result = await ex.packageVerified({
    cid: "cid:owner",
    product: "veil",
    uses: ["research"],
    sizeEstimate: 1,
    title: "t",
    description: "d",
    schema: "s",
    licenseTerms: "CDAT-research-1y",
    priceUsd: 1,
    privacyLevel: "aggregated",
    catalogue: [packet("o3")],
    scopes: (refused.scopes as string[]).filter((s) => s !== "license"),
  });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, "uses");
});

test("offer: revoking withdraws the licences and the listing together", async () => {
  const ex = exchange();
  await ex.consent.grant({ cid: "cid:owner", product: "veil", scopes: ["research"], purpose: DATA_LICENSING });
  const ledger = new ConsentLedger();
  ledger.grant({ owner: "cid:owner", product: "veil", scopes: ["location"] });
  const result = await ex.packageVerified({
    cid: "cid:owner",
    product: "veil",
    uses: ["research"],
    sizeEstimate: 1,
    title: "t",
    description: "d",
    schema: "s",
    licenseTerms: "CDAT-research-1y",
    priceUsd: 1,
    privacyLevel: "aggregated",
    catalogue: [packet("o4")],
    scopes: ledger.get("cid:owner", "veil")!.scopes,
  });
  if (!result.ok) return assert.fail(result.detail);
  const out = await ex.revokeOffer(result.dataset.id, result.licences);
  assert.equal(out.delisted, true);
  assert.equal(out.withdrawn, 1);
  assert.equal(ex.catalog.get(result.dataset.id)?.status, "revoked");
});

test("offer: a preview needs no consent yet", async () => {
  const ex = exchange();
  const p = ex.previewOffer({ cid: "cid:owner", product: "veil", uses: ["research"], sizeEstimate: 1, catalogue: [packet("p1")] });
  assert.equal(p.check.ok, false);
  assert.equal(p.summary.packets, 1);
  assert.match(p.description, /1 packets/);
});

test("products: the policy reader knows what may be listed", () => {
  assert.equal(listable("spectre"), true);
  assert.equal(listable("eon"), false);
  assert.deepEqual(excluded().sort(), ["aether", "eon", "odin"]);
  assert.deepEqual(policyProduct("odin").sources.includes("location"), true);
  assert.throws(() => policyProduct("nope"), /Unknown product/);
});
