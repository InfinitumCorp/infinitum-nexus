/**
 * Why a packet did not make it. Every gate records a drop with the packet id and a reason, so a UI can
 * answer "why was this not collected?" without guessing.
 *
 * A drop's `detail` can quote a capture field (the catcher reason, a bad value), so at rest it is
 * sealed like a payload, under the log's own 512-bit secret and a key per owner.
 */
import { newSiloSecret, openPayload, ownerKey, sealPayload } from "./atrest.ts";

export type DropReason =
  | "unknown_source"
  | "not_owned"
  | "no_consent"
  | "consent_expired"
  | "consent_withdrawn"
  | "paused"
  | "scope_missing"
  | "rate_limited"
  | "budget"
  | "quality"
  | "not_connected"
  | "source_off"
  | "invalid"
  | "duplicate";

export interface Drop {
  id: string;
  owner: string;
  product: string;
  source: string;
  reason: DropReason;
  detail: string;
  at: string;
}

/** A drop as kept: the detail is the sealed form, not the sentence. */
export type StoredDrop = Omit<Drop, "detail"> & { detail: string };

export type DropSink = (drop: Drop) => void;

const DEFAULT_CAP = 200;

/** A bounded ring per owner. Oldest drops roll off first. */
export class DropLog {
  private readonly byOwner = new Map<string, StoredDrop[]>();

  private readonly cap: number;

  private readonly secret: Uint8Array;

  private readonly keys = new Map<string, Buffer>();

  constructor(cap = DEFAULT_CAP, secret: Uint8Array = newSiloSecret()) {
    this.cap = cap;
    if (!Number.isInteger(cap) || cap < 1) throw new Error("cap must be a positive integer");
    if (secret.length !== 64) throw new Error(`a drop log secret must be 64 bytes (512 bits), got ${secret.length}`);
    this.secret = secret;
  }

  private keyFor(owner: string): Buffer {
    let key = this.keys.get(owner);
    if (!key) {
      key = ownerKey(this.secret, "drops", owner);
      this.keys.set(owner, key);
    }
    return key;
  }

  record(drop: Omit<Drop, "id" | "at"> & { at?: Date }): Drop {
    const full: Drop = { ...drop, id: `drp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, at: (drop.at ?? new Date()).toISOString() };
    const stored: StoredDrop = { ...full, detail: sealPayload({ payload: { d: full.detail } }, this.keyFor(full.owner)) };
    const list = this.byOwner.get(full.owner) ?? [];
    list.push(stored);
    if (list.length > this.cap) list.splice(0, list.length - this.cap);
    this.byOwner.set(full.owner, list);
    return full;
  }

  private open(drop: StoredDrop): Drop {
    const { d } = openPayload(drop.detail, this.keyFor(drop.owner)).payload;
    return { ...drop, detail: typeof d === "string" ? d : "" };
  }

  list(owner: string, limit = 50): Drop[] {
    return [...(this.byOwner.get(owner) ?? [])].reverse().slice(0, limit).map((d) => this.open(d));
  }

  counts(owner: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const d of this.byOwner.get(owner) ?? []) out[d.reason] = (out[d.reason] ?? 0) + 1;
    return out;
  }

  /** The one drop a person is most likely asking about: the last one for that source. */
  explain(owner: string, source?: string): Drop | undefined {
    const all = [...(this.byOwner.get(owner) ?? [])].reverse();
    const hit = all.find((d) => source === undefined || d.source === source);
    return hit ? this.open(hit) : undefined;
  }
}
