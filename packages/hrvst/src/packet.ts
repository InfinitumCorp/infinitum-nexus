/**
 * A Harvest Packet: one redacted observation with the consent that allowed it, its quality, the uses
 * a licence may take and an expiry.
 *
 * `owner` and `payload` were called `ownerCid` and `observation` before the collection core; both old
 * names are still accepted by `createPacket`.
 */
import type { SourceId } from "./source.ts";
import type { Redaction } from "./redact.ts";
import type { Use } from "./licence.ts";
export interface HarvestPacket {
  /** `hrv_` prefixed, unique while the collector and the gateway are alive. */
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

/** The packet the pre-collection API builds: owner, media type and a provenance digest. */
export function createPacket(owner: string, mediaType: string, provenanceHash: string): HarvestPacket {
  const now = new Date().toISOString();
  return {
    id: `hrv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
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

let counter = 0;

/** A packet id that stays unique inside one process and starts with `hrv_`. */
export function newPacketId(): string {
  counter = (counter + 1) % 1_000_000;
  return `hrv_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * The pre-collection privacy filter: redact one string. Redaction rules live in `redact.ts`.
 */
import { redactString } from "./redact.ts";

export function privacyFilter(field: string, input: string): { value: string; redactions: Redaction[] } {
  return redactString(field, input);
}
