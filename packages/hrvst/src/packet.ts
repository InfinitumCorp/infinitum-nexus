/**
 * A Harvest Packet: the facts of one redacted observation, with the consent that allowed it, its
 * quality, the uses a licence may take and an expiry.
 *
 * `owner` and `payload` were called `ownerCid` and `observation` before the collection core.
 */
import { randomUUID } from "node:crypto";
import type { SourceId } from "./source.ts";
import type { Redaction } from "./redact.ts";
import type { Use } from "./licence.ts";
import { redactString } from "./redact.ts";

export interface HarvestPacket {
  /** A packet id that is already unique stays so; a fresh one also records a mint counter. */
  /** `hrv_` prefixed and unique. */
  id: string;
  owner: string;
  product: string;
  source: SourceId;
  payload: Record<string, unknown>;
  mediaType: string;
  byteSize: number;
  redactions: Redaction[];
  consentId: string;
  consentScopes: readonly string[];
  quality: number;
  permittedUses: Use[];
  observedAt: string;
  expiresAt: string;
  device?: string;
  appVersion?: string;
  /** Firmament provenance entry hash, set after `recordProvenance`. */
  provenanceRef?: string;
  /** Gateway event id, set after a successful push. */
  gatewayEventId?: string;
  /** Where the packet lives now. */
  state: "captured" | "siloed" | "licensed" | "withdrawn";
}

export interface PacketInput {
  id?: string;
  owner: string;
  mediaType: string;
  payload?: Record<string, unknown>;
  /** Provenance digest when no payload is available; kept next to the facts. */
  provenanceHash?: string;
  observedAt?: string;
  quality?: number;
  permittedUses?: Use[];
}

/** A packet id that stays unique and starts with `hrv_`. */
export function newPacketId(): string {
  return `hrv_${randomUUID()}`;
}

/** The packet the pre-collection API builds: owner, media type and a provenance digest. */
export function createPacket(owner: string, mediaType: string, provenanceHash: string): HarvestPacket {
  const now = new Date().toISOString();
  return {
    id: newPacketId(),
    owner,
    product: "hrvst",
    source: "media",
    payload: { provenanceHash },
    mediaType,
    byteSize: 0,
    redactions: [],
    consentId: "",
    consentScopes: [],
    quality: 1,
    permittedUses: ["public_stats", "research"],
    observedAt: now,
    expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
    state: "captured",
  };
}

/**
 * The pre-collection privacy filter: redact one string. Redaction rules live in `redact.ts`.
 */
export function privacyFilter(field: string, input: string): { value: string; redactions: Redaction[] } {
  return redactString(field, input);
}
