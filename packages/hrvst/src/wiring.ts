/**
 * Every product that runs HRVST, and what each one may collect.
 *
 * `PRODUCT_HEADS` maps a product id to its collector factory. `coverage()` lists the registry so a
 * survey can prove no product was left out.
 */
import { POLICIES } from "./registry.ts";
import type { SourceId } from "./source.ts";
import {
  veilCollector,
  spectreCollector,
  fabricCollector,
  eonCollector,
  aetherCollector,
  architectCollector,
  scalvsCollector,
  metatronCollector,
  cumulusCollector,
  firmCollector,
  firmamentCollector,
  eideticCollector,
  exchangeCollector,
  odinCollector,
} from "./product-heads.ts";

export interface ProductWiring {
  product: string;
  display: string;
  military: boolean;
  sources: readonly SourceId[];
  collect: typeof veilCollector;
}

const heads = {
  veil: veilCollector,
  spectre: spectreCollector,
  fabric: fabricCollector,
  eon: eonCollector,
  aether: aetherCollector,
  architect: architectCollector,
  scalvs: scalvsCollector,
  metatron: metatronCollector,
  cumulus: cumulusCollector,
  firm: firmCollector,
  firmament: firmamentCollector,
  eidetic: eideticCollector,
  "cumulus-exchange": exchangeCollector,
  odin: odinCollector,
} as const;

export type WiredProductId = keyof typeof heads;

/** Every wired product, by policy. */
export const PRODUCT_HEADS: Record<WiredProductId, ProductWiring> = Object.fromEntries(
  Object.entries(heads).map(([product, collect]) => [
    product,
    { product, display: POLICIES[product].display, military: POLICIES[product].military, sources: POLICIES[product].sources, collect },
  ]),
) as unknown as Record<WiredProductId, ProductWiring>;

/** One row per registry product: wired or not, military or not, and its sources. */
export function coverage(): { product: string; display: string; wired: boolean; military: boolean; sources: readonly SourceId[]; licence: string; selfServe: boolean }[] {
  return Object.values(POLICIES).map((p) => ({
    product: p.product,
    display: p.display,
    wired: Object.prototype.hasOwnProperty.call(PRODUCT_HEADS, p.product),
    military: p.military,
    sources: p.sources,
    licence: p.licence,
    selfServe: p.selfServe,
  }));
}

/** Products whose data the shared platform gateway refuses. */
export function militaryProducts(): string[] {
  return Object.values(POLICIES).filter((p) => p.military).map((p) => p.product);
}
