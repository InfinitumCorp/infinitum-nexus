/**
 * Firmament public anchor filter.
 *
 * A record whose payload is `classification: "mil"` stays on the local ledger.
 * It is left out of the hash list prepared for a public Base anchor, so a MIL
 * audit entry is not published with the civil root.
 */
import { prepareAnchor, type AnchorProof } from "./anchoring.ts";

export function isMilPayload(payload: Record<string, unknown>): boolean {
  return payload.classification === "mil";
}

export function hashesForPublicAnchor(entries: readonly { hash: string; payload: Record<string, unknown> }[]): string[] {
  return entries.filter((entry) => !isMilPayload(entry.payload)).map((entry) => entry.hash);
}

export function preparePublicAnchor(entries: readonly { hash: string; payload: Record<string, unknown> }[]): AnchorProof {
  return prepareAnchor(hashesForPublicAnchor(entries));
}
