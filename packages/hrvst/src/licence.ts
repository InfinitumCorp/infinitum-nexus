/**
 * Licensing. A packet is either kept in the silo or licensed; a licence can be withdrawn.
 *
 * Permitted uses are the intersection of the consent scopes, the product policy and the owner's own
 * list, so a licence never grants more than any one of them allows.
 */
import type { HarvestPacket } from "./packet.ts";
import type { ConsentScope } from "./consent.ts";

export type Use = "public_stats" | "commercial_model" | "research" | "synthetic_training";

export const USES: readonly Use[] = ["public_stats", "commercial_model", "research", "synthetic_training"];

export interface Licence {
  id: string;
  packetId: string;
  owner: string;
  licensee: string;
  uses: readonly Use[];
  terms: string;
  scopes: readonly ConsentScope[];
  issuedAt: string;
  withdrawnAt?: string;
}

export const TERMS = ["CC-BY-4.0", "CDAT-commercial-1y", "CDAT-research-1y", "CDAT-restricted-1y"] as const;
export type Terms = (typeof TERMS)[number];

export type LicenceVerdict = { ok: true; licence: Licence } | { ok: false; reason: "terms" | "uses" | "hard_scope" | "revoked" };

export function isUse(value: string): value is Use {
  return (USES as readonly string[]).includes(value);
}

/** Uses still allowed once the withdrawn ones are taken off. */
export function permittedUses(packet: HarvestPacket, withdrawn: readonly Use[] = []): Use[] {
  return packet.permittedUses.filter((u) => withdrawn.indexOf(u) < 0);
}

export interface LicenceInput {
  packet: HarvestPacket;
  licensee: string;
  terms: string;
  uses: readonly string[];
  scopes: readonly ConsentScope[];
  now?: Date;
  /** Set by a product whose policy is `hard`: the `license` scope must be in the consent. */
  hard: boolean;
}

export function licence(input: LicenceInput): LicenceVerdict {
  if (!input.licensee.trim()) return { ok: false, reason: "terms" };
  if (TERMS.indexOf(input.terms as Terms) < 0) return { ok: false, reason: "terms" };
  const uses: Use[] = [];
  for (const u of input.uses) {
    if (!isUse(u)) return { ok: false, reason: "uses" };
    if (input.packet.permittedUses.indexOf(u) < 0) return { ok: false, reason: "uses" };
    uses.push(u);
  }
  if (uses.length === 0) return { ok: false, reason: "uses" };
  if (input.scopes.indexOf("license") < 0) return { ok: false, reason: "hard_scope" };
  if (input.hard && input.scopes.indexOf(input.packet.source) < 0) return { ok: false, reason: "hard_scope" };
  return {
    ok: true,
    licence: {
      id: `lic_${input.packet.id}_${Math.random().toString(36).slice(2, 8)}`,
      packetId: input.packet.id,
      owner: input.packet.owner,
      licensee: input.licensee,
      uses,
      terms: input.terms,
      scopes: [...input.scopes],
      issuedAt: (input.now ?? new Date()).toISOString(),
    },
  };
}

export function withdraw(licenceIn: Licence, now = new Date()): Licence {
  return { ...licenceIn, withdrawnAt: now.toISOString() };
}
