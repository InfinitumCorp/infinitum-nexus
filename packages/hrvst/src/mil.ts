/**
 * HRVST military hold.
 *
 * Military products (ÆTHER, E(O)N, ODIN) stay in the owner's silo. A packet is
 * not released to the owner-facing review queue until the owner has consented
 * and a person has reviewed it. It is never marked exchangeable.
 */
import { exchangeable } from "./exchange.ts";
import type { HarvestPacket } from "./packet.ts";
import { militaryProducts } from "./wiring.ts";

export interface MilitaryHold {
  product: string;
  exchange: false;
  released: boolean;
  reason?: string;
  reviewer?: string;
}

export function militaryHold(input: { product: string; consent: boolean; reviewer?: string; packet?: HarvestPacket; scopes?: readonly string[] }): MilitaryHold {
  if (!militaryProducts().includes(input.product)) throw new Error(`${input.product} is not an HRVST military product`);
  if (input.packet && exchangeable(input.packet, input.scopes ?? ["license", input.packet.source], true)) {
    throw new Error("a military packet cannot be exchangeable");
  }
  if (!input.consent) return { product: input.product, exchange: false, released: false, reason: "consent required" };
  const reviewer = input.reviewer?.trim() ?? "";
  if (!reviewer) return { product: input.product, exchange: false, released: false, reason: "human review required" };
  return { product: input.product, exchange: false, released: true, reviewer };
}
