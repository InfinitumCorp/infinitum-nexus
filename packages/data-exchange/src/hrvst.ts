/**
 * HRVST at the Exchange.
 *
 * The Exchange serves two kinds of listing and both now start here: datasets a product packages
 * through its own collector (metadata the gateway already holds), and datasets assembled from an
 * owner's harvest catalogue. Either way `sellOffer` writes a licence against the actual packets, so
 * `withdrawSale` can take it back again, and `revokeOffer` takes the listing down the moment the
 * owner's consent goes.
 */
import type { HarvestPacket, Licence, Use } from "@infinitum/hrvst";
import { licence, withdraw } from "@infinitum/hrvst";
import type { DataExchange } from "./index.ts";
import { describe, gate, packageable, summary, type Listing } from "./lifecycle.ts";
import type { Dataset } from "./types.ts";

export type OfferRejection = "gate" | "consent" | "terms" | "uses" | "not_found";

export type OfferResult = { ok: true; dataset: Dataset; licences: Licence[]; summary: ReturnType<typeof summary>; description: string } | { ok: false; reason: OfferRejection; detail: string };

export interface OfferInput extends Listing {
  title: string;
  description: string;
  schema: string;
  licenseTerms: string;
  priceUsd: number;
  privacyLevel: "anonymized" | "pseudonymized" | "aggregated";
  /** The owner's catalogue; only packetable rows are licensed. */
  catalogue: readonly HarvestPacket[];
  /** Consent scopes the owner holds in HRVST. A licence needs `license`, a foreign one also `export`. */
  scopes: readonly string[];
}

/** Price a catalogue for display before anyone sells it. */
export function preview(exchange: DataExchange, input: Listing & { catalogue: readonly HarvestPacket[] }) {
  const check = gate(exchange, input, input.catalogue);
  return { check, summary: summary(input.catalogue), description: describe(input, input.catalogue) };
}

/** Package a catalogue into one dataset and write a licence for each row. */
export async function createOffer(exchange: DataExchange, input: OfferInput): Promise<OfferResult> {
  const check = gate(exchange, input, input.catalogue);
  const rows = packageable(input.catalogue);
  if (!check.ok) {
    // A licence the owner's scopes cannot carry is the more useful reason when the gate let the row
    // through: "uses" tells the owner to grant `license`, "gate" tells them to consent first.
    const carried = rows.every((p) => licence({ packet: p, licensee: input.cid, terms: input.licenseTerms, uses: input.uses, scopes: input.scopes as never, hard: true }).ok);
    return { ok: false, reason: carried ? "gate" : "uses", detail: check.reason ?? "not eligible" };
  }
  const issued: Licence[] = [];
  for (const packet of rows) {
    const verdict = licence({
      packet,
      licensee: input.cid,
      terms: input.licenseTerms,
      uses: input.uses,
      scopes: input.scopes as never,
      hard: true,
    });
    if (!verdict.ok) return { ok: false, reason: verdict.reason === "terms" ? "terms" : "uses", detail: `packet ${packet.id}: ${verdict.reason}` };
    issued.push(verdict.licence);
  }
  const desc = describe(input, input.catalogue);
  const { dataset } = await exchange.packageDataset({
    cid: input.cid,
    product: input.product as never,
    title: input.title,
    description: `${input.description} — ${desc}`,
    schema: input.schema,
    sizeEstimate: input.sizeEstimate,
    privacyLevel: input.privacyLevel,
    licenseTerms: input.licenseTerms,
    priceUsd: input.priceUsd,
    scopes: [...input.uses],
  });
  return { ok: true, dataset, licences: issued, summary: summary(input.catalogue), description: desc };
}

/** Take a listing down and withdraw every licence written for it. */
export function revokeOffer(exchange: DataExchange, datasetId: string, licences: readonly Licence[], now = new Date()): { delisted: boolean; withdrawn: number } {
  const ds = exchange.catalog.get(datasetId);
  let delisted = false;
  if (ds && ds.status !== "revoked") {
    exchange.catalog.updateStatus(datasetId, "revoked");
    delisted = true;
  }
  const withdrawn = licences.map((l) => withdraw(l, now));
  return { delisted, withdrawn: withdrawn.length };
}

/** Withdraw the licences of one sale only, leaving the rest of the listing up. */
export function withdrawSale(licences: readonly Licence[], packetIds: readonly string[], now = new Date()): Licence[] {
  return licences.map((l) => (packetIds.includes(l.packetId) ? withdraw(l, now) : l));
}

/** How much of a listing is still licensed, 0–1. */
export function coverageAfter(licences: readonly Licence[]): number {
  if (licences.length === 0) return 1;
  return Math.round((licences.filter((l) => l.withdrawnAt === undefined).length / licences.length) * 1000) / 1000;
}

/** Uses the listing may still offer after some licences were withdrawn. */
export function remainingUses(licences: readonly Licence[]): Use[] {
  const out = new Set<Use>();
  for (const l of licences) if (l.withdrawnAt === undefined) for (const u of l.uses) out.add(u);
  return [...out].sort();
}
