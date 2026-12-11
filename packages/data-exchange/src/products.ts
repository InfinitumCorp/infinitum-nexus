/**
 * A product identified by its HRVST policy.
 *
 * The Exchange knew about a fixed list of products. Now a product is whatever HRVST says it is: its
 * policy carries the sources it owns, whether it is military (and so excluded from public listing)
 * and how hard a licence is. `policyProduct()` is the reader.
 */
import { POLICIES } from "@infinitum/hrvst";
import type { SourceId } from "@infinitum/hrvst";
import type { ProductId } from "./types.ts";

export interface ProductPolicy {
  product: ProductId;
  military: boolean;
  sources: readonly SourceId[];
  licence: "standard" | "hard";
  selfServe: boolean;
}

/** Every product HRVST knows, as the Exchange sees it. */
export function policies(): ProductPolicy[] {
  return Object.values(POLICIES).map((p) => ({
    product: p.product as ProductId,
    military: p.military,
    sources: p.sources,
    licence: p.licence,
    selfServe: p.selfServe,
  }));
}

/** One product's policy. */
export function policyProduct(product: string): ProductPolicy {
  const found = policies().find((p) => p.product === product);
  if (!found) throw new Error(`Unknown product: ${product}`);
  return found;
}

/** May this product ever reach the public exchange? Military editions say no. */
export function listable(product: string): boolean {
  return !policyProduct(product).military;
}

/** Sources a product owns that are also listable. */
export function listableSources(product: string): readonly SourceId[] {
  const p = policyProduct(product);
  return p.military ? [] : p.sources;
}

/** The products that never appear on the exchange. */
export function excluded(): ProductId[] {
  return policies().filter((p) => p.military).map((p) => p.product);
}
