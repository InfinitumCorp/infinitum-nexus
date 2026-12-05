/**
 * Capture receipts. A packet that lands gets a short code the owner can quote and the product can
 * look up; a packet that does not gets the reason in words.
 */
import { randomBytes } from "node:crypto";
import type { DropReason } from "./drop.ts";

export interface Coin {
  code: string;
  kind: "accepted" | "dropped";
  at: string;
  detail?: string;
}

/** Codes avoid look-alike letters so one can be read out loud. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const WORDING: Readonly<Record<DropReason, string>> = Object.freeze({
  unknown_source: "not a source HRVST knows",
  not_owned: "this product does not collect that source",
  no_consent: "you have not consented yet",
  consent_expired: "your consent has expired",
  consent_withdrawn: "you withdrew consent",
  paused: "collection is paused",
  scope_missing: "that source was not in your consent",
  rate_limited: "the capture rate is at its cap",
  budget: "today's allowance is used up",
  quality: "the reading was too poor to keep",
  not_connected: "the account is not connected",
  source_off: "you switched that source off",
  invalid: "the reading was malformed",
  duplicate: "the same reading already arrived",
});

export function _coin(kind: Coin["kind"], now: Date, detail?: string): Coin {
  const bytes = randomBytes(4);
  let code = "";
  for (const b of bytes) code += ALPHABET[b % ALPHABET.length];
  return { code, kind, at: now.toISOString(), ...(detail ? { detail } : {}) };
}

/** A receipt for a landed packet. */
export function accept(id: string, now: Date): Coin {
  if (!id.trim()) throw new Error("A receipt needs the packet id");
  return _coin("accepted", now, id);
}

/** A receipt for a dropped one, with the reason in words. */
export function dropCab(reason: DropReason, now: Date, detail?: string): Coin {
  return _coin("dropped", now, `${WORDING[reason]}${detail ? ` (${detail})` : ""}`);
}

/** Receipts kept per owner, bounded, for the window footer and the API. */
export class CoinBook {
  private readonly byOwner = new Map<string, Coin[]>();

  private readonly cap: number;

  constructor(cap = 50) {
    this.cap = cap;
  }

  add(owner: string, c: Coin): Coin {
    const list = this.byOwner.get(owner) ?? [];
    list.push(c);
    if (list.length > this.cap) list.splice(0, list.length - this.cap);
    this.byOwner.set(owner, list);
    return c;
  }

  list(owner: string): Coin[] {
    return [...(this.byOwner.get(owner) ?? [])].reverse();
  }
}
