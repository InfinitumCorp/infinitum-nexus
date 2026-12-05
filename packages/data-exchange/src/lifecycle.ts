/**
 * Where a dataset's rows come from, and what has to be true before one is sold.
 *
 * A listing is only honest if it can say (a) who consented, (b) which data actually backs it and
 * (c) what the buyer gets. HRVST supplies all three: the owner's grant, the packets that can be
 * packaged, and a summary of what they hold and which uses remain. `gate()` is the single check every
 * listing path runs; a rejection names the one thing to fix.
 */
import type { HarvestPacket } from "@infinitum/hrvst";
import type { Use } from "@infinitum/hrvst";
import type { DataExchange } from "./index.ts";

/** The minimum a listing must be able to say. */
export interface Listing {
  cid: string;
  product: string;
  /** Uses the listing offers. Each must still be permitted on at least one packet. */
  uses: readonly Use[];
  /** Rows the dataset claims. */
  sizeEstimate: number;
}

export interface ListingGate {
  ok: boolean;
  reason?: "no_grant" | "no_packets" | "no_use" | "withdrawn_packet" | "size";
  detail?: string;
}

/** Packets of one source that can still be packaged. */
export function packageable(catalogue: readonly HarvestPacket[], now = new Date()): HarvestPacket[] {
  return catalogue.filter((p) => exclusion(p, now) === null);
}

/** Check a listing against the owner's grant and their catalogue. */
export function gate(exchange: DataExchange, listing: Listing, catalogue: readonly HarvestPacket[]): ListingGate {
  const grant = exchange.consent.findActive(listing.cid, listing.product as never, "data_licensing");
  if (!grant) return { ok: false, reason: "no_grant", detail: "grant data-licensing consent first" };
  const rows = packageable(catalogue);
  if (rows.length === 0) return { ok: false, reason: "no_packets", detail: "there is nothing to package" };
  if (listing.uses.length === 0) return { ok: false, reason: "no_use", detail: "name at least one use" };
  const usable = new Set(rows.flatMap((p) => p.permittedUses));
  const missing = listing.uses.filter((u) => !usable.has(u));
  if (missing.length > 0) return { ok: false, reason: "no_use", detail: `no packet permits ${missing.join(", ")}` };
  if (!Number.isFinite(listing.sizeEstimate) || listing.sizeEstimate <= 0) return { ok: false, reason: "size", detail: "sizeEstimate must be positive" };
  return { ok: true };
}

/** What a buyer is told the dataset holds: bytes, packet count and the uses still on offer. */
export function summary(catalogue: readonly HarvestPacket[]): { packets: number; bytes: number; uses: string[]; sources: string[] } {
  const rows = packageable(catalogue);
  return {
    packets: rows.length,
    bytes: rows.reduce((sum, p) => sum + p.byteSize, 0),
    uses: [...new Set(rows.flatMap((p) => p.permittedUses))].sort(),
    sources: [...new Set(rows.map((p) => p.source))].sort(),
  };
}

/** Why a packet is left out, for the owner's view. `null` means it can be packaged. */
export function exclusion(packet: HarvestPacket, now = new Date()): string | null {
  if (packet.state === "withdrawn") return "withdrawn";
  if (packet.expiresAt <= now.toISOString()) return "expired";
  if (packet.permittedUses.length === 0) return "no use left";
  return null;
}

/** One line the catalog can show next to the dataset. */
export function describe(listing: Listing, catalogue: readonly HarvestPacket[]): string {
  const s = summary(catalogue);
  return `${s.packets} packets, ${s.bytes} bytes from ${s.sources.join(", ") || "no source"}; uses ${s.uses.join(", ") || "none"}; asking ${listing.sizeEstimate}`;
}
