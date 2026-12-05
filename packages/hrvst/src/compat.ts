/**
 * The pre-collection packet API, kept for callers that predate the collection core.
 *
 * `privacyFilter`, `licensePacket` and `keepInSilo` are still exported from index.ts; this module is
 * the same behaviour in one place for anyone importing it directly.
 */
export { createPacket, privacyFilter } from "./packet.ts";
export type { HarvestPacket } from "./packet.ts";

import type { HarvestPacket } from "./packet.ts";

export interface License {
  packetId: string;
  licensee: string;
  terms: string;
  issuedAt: string;
}

export function licensePacket(packet: HarvestPacket, licensee: string, terms: string): License {
  return { packetId: packet.id, licensee, terms, issuedAt: new Date().toISOString() };
}

export function keepInSilo(packet: HarvestPacket): { packetId: string; silo: true } {
  return { packetId: packet.id, silo: true };
}
