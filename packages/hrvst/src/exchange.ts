/**
 * Cumulus Exchange feeds HRVST around a listing: that a dataset was packaged, listed and sold. It
 * also decides what the Exchange may package — `exchangeable` is the rule.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";
import type { HarvestPacket } from "./packet.ts";

export const EXCHANGE_SOURCES = ["app_activity", "mail_metadata"] as const;

/** The Exchange collector for one owner. */
export function exchangeCollector(options: InWireOptions): Collector {
  return inWire("cumulus-exchange", options);
}

export type ListingAction = "packaged" | "listed" | "sold" | "delisted";

/** Record a listing step against its dataset. */
export function captureListing(collector: Collector, datasetId: string, action: ListingAction) {
  return collector.collect({ source: "app_activity", datasetId, feature: "listing", action });
}

/**
 * May the Exchange package this packet? It needs a licence scope, a use to license, and — for a hard
 * policy — the source scope itself. Military products are excluded by their own contract.
 */
export function exchangeable(packet: HarvestPacket, scopes: readonly string[], military = false): boolean {
  if (military) return false;
  if (scopes.indexOf("license") < 0) return false;
  if (packet.permittedUses.length === 0) return false;
  return scopes.indexOf(packet.source) >= 0;
}
