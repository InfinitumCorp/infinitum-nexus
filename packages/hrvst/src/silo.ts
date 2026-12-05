/**
 * HRVST Personal Silo. The owner's own store for packets they keep instead of licensing.
 *
 * A silo is per owner; storage is capped and the oldest packet goes first when a cap is reached.
 *
 * At rest a kept packet stores its payload sealed (512-bit, see `atrest.ts`) and the facts around it
 * as JSON. The measured size is what an entry really occupies: the sealed payload, plus the facts as
 * written. An entry kept before encryption is still the whole old packet with a plaintext payload and
 * is re-sealed the next time the same id is kept.
 */
import { createHash } from "node:crypto";
import { isSealed, newSiloSecret, openPayload, ownerKey, sealPayload, sealedBytes, shield, unshield } from "./atrest.ts";
import type { HarvestPacket } from "./packet.ts";

export interface SiloEntry {
  packet: HarvestPacket;
  bytes: number;
}

/** A kept packet as it sits in the silo: the payload is ciphertext, not the object. */
export interface StoredPacket extends Omit<HarvestPacket, "payload"> {
  /** Sealed payload (`IF512…`). */
  payload: string;
  /** SHA-256 of the facts this entry is bound to. */
  payloadDigest?: string;
}

/** The pre-encryption entry shape, read but never written now. */
type LegacyEntry = Omit<HarvestPacket, "payload"> & { payload: Record<string, unknown> };

export const DEFAULT_SILO_CAP_BYTES = 50 * 1024 * 1024;

export class SiloFullError extends Error {
  constructor() {
    super("The Personal Silo is full; release packets before keeping more.");
    this.name = "SiloFullError";
  }
}

/** A kept entry that no longer opens: wrong key, or the ciphertext was changed. */
export class SiloEntryError extends Error {
  constructor(id: string, cause: string) {
    super(`Silo entry ${id} does not open: ${cause}`);
    this.name = "SiloEntryError";
  }
}

interface SealedEntry {
  stored: StoredPacket | LegacyEntry;
  bytes: number;
}

/** Everything about a packet that is not its payload, in a fixed order, as the digest material. */
function factMaterial(packet: HarvestPacket): string {
  return JSON.stringify([
    packet.id,
    packet.owner,
    packet.product,
    packet.source,
    packet.mediaType,
    packet.byteSize,
    packet.redactions,
    packet.consentId,
    packet.consentScopes,
    packet.quality,
    packet.permittedUses,
    packet.observedAt,
    packet.expiresAt,
    packet.device ?? null,
    packet.appVersion ?? null,
    packet.provenanceRef ?? null,
    packet.gatewayEventId ?? null,
    packet.state,
  ]);
}

/** Digest of the facts an entry is bound to. */
function payloadDigest(packet: HarvestPacket): string {
  return createHash("sha256").update(factMaterial(packet)).digest("hex");
}

/** True for an entry written before encryption: a whole packet whose payload is still an object. */
function isLegacy(entry: SealedEntry): boolean {
  return typeof (entry.stored as { payload?: unknown }).payload !== "string";
}

export class PersonalSilo {
  private readonly byOwner = new Map<string, Map<string, SealedEntry>>();

  private readonly capBytes: number;

  private readonly secret: Uint8Array;

  private readonly keys = new Map<string, Buffer>();

  constructor(capBytes = DEFAULT_SILO_CAP_BYTES, secret: Uint8Array = newSiloSecret()) {
    this.capBytes = capBytes;
    if (!Number.isFinite(capBytes) || capBytes < 0) throw new Error("capBytes must be a non-negative number");
    if (secret.length !== 64) throw new Error(`a silo secret must be 64 bytes (512 bits), got ${secret.length}`);
    this.secret = secret;
  }

  private keyFor(owner: string): Buffer {
    let key = this.keys.get(owner);
    if (!key) {
      key = ownerKey(this.secret, "silo", owner);
      this.keys.set(owner, key);
    }
    return key;
  }

  /**
   * Keep a packet, replacing any earlier keep of the same id. At the cap the oldest entry goes.
   *
   * An entry that alone is larger than the cap is refused. A re-keep of a packet already held buys
   * no extra room and never evicts anything, so re-stamping the same packet is always safe.
   */
  keep(packet: HarvestPacket): HarvestPacket {
    const room = this.byOwner.get(packet.owner) ?? new Map<string, SealedEntry>();
    const kept: HarvestPacket = { ...packet, state: "siloed" };
    const previous = room.get(packet.id);
    const next = this.measure(this.seal(kept, previous));
    if (next.bytes > this.capBytes) throw new SiloFullError();
    if (previous) {
      room.set(packet.id, next);
      this.byOwner.set(packet.owner, room);
      return kept;
    }
    room.set(packet.id, next);
    while (this.usedBytes(packet.owner) > this.capBytes) {
      const oldest = [...room.entries()]
        .filter(([id]) => id !== packet.id)
        .sort((a, b) => String(a[1].stored.observedAt).localeCompare(String(b[1].stored.observedAt)) || a[0].localeCompare(b[0]))[0];
      if (!oldest) break;
      room.delete(oldest[0]);
    }
    this.byOwner.set(packet.owner, room);
    return kept;
  }

  private measure(stored: SealedEntry["stored"]): SealedEntry {
    const { payload, ...facts } = stored;
    const size = typeof payload === "string" ? sealedBytes(payload) : Buffer.byteLength(JSON.stringify(payload ?? {}));
    return { stored, bytes: Buffer.byteLength(JSON.stringify(facts)) + size };
  }

  private seal(packet: HarvestPacket, previous: SealedEntry | undefined): StoredPacket {
    const digest = payloadDigest(packet);
    // A legacy entry carries no digest, so re-sealing it from its plaintext must not bind one.
    const keepDigest = previous === undefined || !isLegacy(previous);
    const stored = sealPayload({ payload: shield(packet.payload), ...(keepDigest ? { payloadDigest: digest } : {}) }, this.keyFor(packet.owner));
    const { payload: _payload, ...facts } = packet;
    return { ...facts, state: "siloed", ...(keepDigest ? { payloadDigest: digest } : {}), payload: stored };
  }

  /** Open one entry for its owner. Throws {@link SiloEntryError} rather than hand back history. */
  private open(owner: string, entry: SealedEntry): HarvestPacket {
    // A legacy entry is the whole old packet, payload included: nothing to decrypt.
    if (isLegacy(entry)) {
      const legacy = entry.stored as LegacyEntry;
      const { payload, ...facts } = legacy;
      return { ...facts, payload: unshield(payload) } as HarvestPacket;
    }
    const { payload: sealed, payloadDigest: digest, ...facts } = entry.stored as StoredPacket;
    let doc;
    try {
      doc = openPayload(sealed, this.keyFor(owner));
    } catch (err) {
      throw new SiloEntryError(facts.id, err instanceof Error ? err.message : String(err));
    }
    const packet = { ...facts, payload: unshield(doc.payload) } as HarvestPacket;
    const bound = doc.payloadDigest ?? digest;
    if (bound !== undefined && bound !== payloadDigest(packet)) throw new SiloEntryError(packet.id, "the facts around the payload changed");
    return packet;
  }

  get(owner: string, id: string): HarvestPacket | undefined {
    const entry = this.byOwner.get(owner)?.get(id);
    return entry ? this.open(owner, entry) : undefined;
  }

  list(owner: string, source?: string): HarvestPacket[] {
    const room = this.byOwner.get(owner);
    if (!room) return [];
    return [...room.values()].map((e) => this.open(owner, e)).filter((p) => source === undefined || p.source === source);
  }

  /** The entry as stored, payload still sealed (or plaintext if it predates encryption). */
  stored(owner: string, id: string): (StoredPacket | LegacyEntry) | undefined {
    const entry = this.byOwner.get(owner)?.get(id);
    return entry ? structuredClone(entry.stored) : undefined;
  }

  /** Bytes one entry occupies at rest. */
  sizeOf(owner: string, id: string): number | undefined {
    return this.byOwner.get(owner)?.get(id)?.bytes;
  }

  remove(owner: string, id: string): boolean {
    return this.byOwner.get(owner)?.delete(id) ?? false;
  }

  usedBytes(owner: string): number {
    let total = 0;
    for (const e of this.byOwner.get(owner)?.values() ?? []) total += e.bytes;
    return total;
  }

  /** Share of the cap in use, 0–1. */
  pressure(owner: string): number {
    if (this.capBytes === 0) return 1;
    return Math.min(1, this.usedBytes(owner) / this.capBytes);
  }

  count(owner: string): number {
    return this.byOwner.get(owner)?.size ?? 0;
  }

  /** True when this entry is still the plaintext form from before encryption. */
  static isLegacyEntry(stored: StoredPacket | LegacyEntry | undefined): boolean {
    return stored !== undefined && !isSealed(String(stored.payload));
  }
}
