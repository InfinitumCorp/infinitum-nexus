/**
 * HRVST supply for every collector.
 *
 * A collector used to package whatever it was told. Now it reads the owner's harvest catalogue: the
 * dataset it offers is described from real packets, its uses come from those packets, and a
 * catalogue with nothing listable says so instead of listing an empty shell.
 *
 * `supplyFor` is the whole bridge. When the caller supplies nothing (older code, newer callers), the
 * collector still works with an empty catalogue and says "no_packets".
 */
import type { HarvestPacket } from "@infinitum/hrvst";
import { summary } from "./lifecycle.ts";
import type { ProductId } from "./types.ts";

/** What HRVST hands a collector for one owner and product. */
export interface Supply {
  product: ProductId;
  catalogue: readonly HarvestPacket[];
  /** The owner's HRVST consent scopes; a licence needs `license`. */
  scopes: readonly string[];
}

export type SupplySource = (cid: string, product: ProductId) => Supply | undefined | Promise<Supply | undefined>;

/** A supply carrying nothing: the product is known, the catalogue is not. */
export function emptySupply(product: ProductId): Supply {
  return { product, catalogue: [], scopes: [] };
}

/** Plain prose a buyer reads, from the packets that would actually be licensed. */
export function offerText(supply: Supply, base: string): string {
  const s = summary(supply.catalogue);
  if (s.packets === 0) return `${base} — no listable packets yet`;
  return `${base} — ${s.packets} packets, ${s.bytes} bytes, sources ${s.sources.join(", ")}`;
}

/** Uses the listing may offer: those still on at least one packet. */
export function offerUses(supply: Supply): string[] {
  return summary(supply.catalogue).uses;
}

/** What the collector reports when it has nothing to list. */
export function blockedReason(supply: Supply): string | undefined {
  if (supply.scopes.length > 0 && supply.scopes.indexOf("license") < 0) return "no_license_scope";
  if (supply.catalogue.length === 0) return "no_packets";
  return undefined;
}
