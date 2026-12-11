/**
 * Provenance. A packet's facts, never its contents, are committed to Firmament when asked.
 *
 * The record is a `provenance` entry for the product and the owner, carrying the packet's SHA-256,
 * the consent id and the redaction counts.
 */
import { createHash } from "node:crypto";
import type { Ledger, Signer } from "@infinitum/firmament";
import type { HarvestPacket } from "./packet.ts";

/** Order-sensitive digest of a packet, so two different packets never share a hash. */
export function packetDigest(packet: HarvestPacket): string {
  const material = JSON.stringify([
    packet.id,
    packet.owner,
    packet.product,
    packet.source,
    packet.observedAt,
    packet.mediaType,
    packet.byteSize,
    packet.quality,
    packet.payload,
    packet.redactions,
  ]);
  return createHash("sha256").update(material).digest("hex");
}

export interface ProvenanceInput {
  ledger: Ledger;
  signer: Signer;
}

/** Append the provenance record and return the packet with its reference set. */
export async function recordProvenance(input: ProvenanceInput, packet: HarvestPacket): Promise<HarvestPacket> {
  const digest = packetDigest(packet);
  const entry = await input.ledger.append(
    {
      type: "provenance",
      product: packet.product,
      actor: packet.owner,
      subject: `hrv_packet:${packet.id}`,
      payload: {
        digest,
        source: packet.source,
        consentId: packet.consentId,
        redactions: packet.redactions.length,
        quality: packet.quality,
      },
    },
    input.signer,
  );
  return { ...packet, provenanceRef: entry.hash };
}

export interface ProvenanceCheck {
  ok: boolean;
  reason?: "no_record" | "digest_mismatch";
}

/** Re-hash the packet and compare it with the record. A changed payload fails. */
export async function verifyProvenance(ledger: Ledger, recordHash: string, packet: HarvestPacket): Promise<ProvenanceCheck> {
  const entry = (await ledger.entries()).find((e) => e.hash === recordHash);
  if (!entry) return { ok: false, reason: "no_record" };
  if (entry.payload.digest !== packetDigest(packet)) return { ok: false, reason: "digest_mismatch" };
  return { ok: true };
}
