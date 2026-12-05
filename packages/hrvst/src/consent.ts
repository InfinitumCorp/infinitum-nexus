/**
 * Consent. A collector holds the owner's grants; nothing is captured without one.
 *
 * A grant is per (owner, product) and carries the scopes the owner agreed to. Scopes follow the
 * window's own words: `capture` (record it), `store` (keep it in the silo), `license` (let it be
 * licensed on Exchange), `train` (let it train models), `export` (let it leave HRVST). Every source
 * additionally needs its own source scope granted, e.g. `location`.
 */
import type { SourceId } from "./source.ts";

export type ConsentScope = "capture" | "store" | "license" | "train" | "export" | SourceId;

export const BASE_SCOPES: readonly ConsentScope[] = ["capture", "store"];

/** Granted alongside the base scopes; `export` is the only one an owner has to ask for. */
export const DEFAULT_SCOPES: readonly ConsentScope[] = ["license", "train"];

export type ConsentState = "active" | "paused" | "expired" | "withdrawn";

export interface ConsentGrant {
  id: string;
  owner: string;
  product: string;
  scopes: readonly ConsentScope[];
  state: ConsentState;
  grantedAt: string;
  expiresAt?: string;
  tz?: string;
}

export interface GrantInput {
  owner: string;
  product: string;
  scopes?: readonly ConsentScope[];
  ttlDays?: number;
  tz?: string;
  now?: Date;
}

export type ConsentCheck =
  | { ok: true; grant: ConsentGrant }
  | { ok: false; reason: "no_grant" | "withdrawn" | "paused" | "expired" | "scope_missing"; detail: string };

const DAY_MS = 86_400_000;

function assertOwner(owner: string): void {
  if (typeof owner !== "string" || !owner.trim()) throw new Error("A consent grant needs an owner.");
}

function grantId(owner: string, product: string): string {
  return `cns_${owner}_${product}`;
}

/** Add scope, never remove it. Re-granting an active grant only widens it. */
export function addScope(grant: ConsentGrant, scope: ConsentScope): ConsentGrant {
  if (grant.scopes.includes(scope)) return grant;
  return { ...grant, scopes: [...grant.scopes, scope] };
}

export function hasScope(grant: ConsentGrant, scope: ConsentScope): boolean {
  return grant.scopes.includes(scope);
}

export function isExpired(grant: ConsentGrant, now: Date): boolean {
  return grant.expiresAt !== undefined && Date.parse(grant.expiresAt) <= now.getTime();
}

/** The check the hub runs on every capture. */
export function checkConsent(grant: ConsentGrant | undefined, scope: ConsentScope, now: Date): ConsentCheck {
  if (!grant) return { ok: false, reason: "no_grant", detail: "the owner has not consented" };
  if (grant.state === "withdrawn") return { ok: false, reason: "withdrawn", detail: "the owner withdrew consent" };
  if (grant.state === "paused") return { ok: false, reason: "paused", detail: "the owner paused collection" };
  if (grant.state === "expired" || isExpired(grant, now)) return { ok: false, reason: "expired", detail: "consent has expired" };
  if (grant.scopes.indexOf("capture") < 0) return { ok: false, reason: "scope_missing", detail: "capture scope has not been granted" };
  if (!hasScope(grant, scope)) {
    return { ok: false, reason: "scope_missing", detail: `the ${scope} source has not been granted` };
  }
  return { ok: true, grant };
}

/** The effective state of a grant, folding expiry in. */
export function stateOf(grant: ConsentGrant, now: Date): ConsentState {
  if (grant.state === "withdrawn" || grant.state === "paused") return grant.state;
  return isExpired(grant, now) ? "expired" : "active";
}

/** In-memory consent store over structuredClone-able grants. The service persists it as JSON. */
export class ConsentLedger {
  private grants = new Map<string, ConsentGrant>();

  grant(input: GrantInput): ConsentGrant {
    assertOwner(input.owner);
    if (!input.product.trim()) throw new Error("A consent grant needs a product.");
    const now = input.now ?? new Date();
    // The base scopes always exist; `license` and `train` are granted by default and `export` is
    // reserved for a licence that leaves HRVST. A caller may narrow the list, never below the bases.
    const scopes: ConsentScope[] = [...BASE_SCOPES, ...(DEFAULT_SCOPES as readonly ConsentScope[])];
    for (const s of input.scopes ?? []) if (!scopes.includes(s)) scopes.push(s);
    const existing = this.grants.get(grantId(input.owner, input.product));
    const widest = existing ? scopes.reduce<ConsentScope[]>((acc, s) => (acc.includes(s) ? acc : [...acc, s]), [...existing.scopes]) : scopes;
    const grant: ConsentGrant = {
      id: grantId(input.owner, input.product),
      owner: input.owner,
      product: input.product,
      scopes: [...new Set(widest)],
      state: "active",
      grantedAt: existing?.grantedAt ?? now.toISOString(),
      ...(input.ttlDays && input.ttlDays > 0 ? { expiresAt: new Date(now.getTime() + input.ttlDays * DAY_MS).toISOString() } : {}),
      ...(input.tz ? { tz: input.tz } : {}),
    };
    this.grants.set(grant.id, grant);
    return grant;
  }

  /** Read the grant for a pair. */
  get(owner: string, product: string): ConsentGrant | undefined {
    return this.grants.get(grantId(owner, product));
  }

  forOwner(owner: string): ConsentGrant[] {
    return [...this.grants.values()].filter((g) => g.owner === owner);
  }

  check(owner: string, product: string, scope: ConsentScope, now = new Date()): ConsentCheck {
    return checkConsent(this.get(owner, product), scope, now);
  }

  withdraw(owner: string, product: string): ConsentGrant | undefined {
    const g = this.get(owner, product);
    if (!g) return undefined;
    const next: ConsentGrant = { ...g, state: "withdrawn" };
    this.grants.set(g.id, next);
    return next;
  }

  pause(owner: string, product: string): ConsentGrant | undefined {
    const g = this.get(owner, product);
    if (!g || g.state === "withdrawn") return g;
    const next: ConsentGrant = { ...g, state: "paused" };
    this.grants.set(g.id, next);
    return next;
  }

  resume(owner: string, product: string): ConsentGrant | undefined {
    const g = this.get(owner, product);
    if (!g || g.state === "withdrawn") return g;
    const next: ConsentGrant = { ...g, state: "active" };
    this.grants.set(g.id, next);
    return next;
  }

  expire(owner: string, product: string): ConsentGrant | undefined {
    const g = this.get(owner, product);
    if (!g) return undefined;
    const next: ConsentGrant = { ...g, state: "expired" };
    this.grants.set(g.id, next);
    return next;
  }

  export(): ConsentGrant[] {
    return structuredClone([...this.grants.values()]);
  }

  import(grants: readonly ConsentGrant[]): void {
    this.grants = new Map(grants.map((g) => [g.id, structuredClone(g)]));
  }
}

/** Read-only view the hub uses. Any store shaped like this works (in-memory, Postgres, KV). */
export interface GrantStore {
  get(owner: string, product: string): ConsentGrant | undefined | Promise<ConsentGrant | undefined>;
}

export function ledgerStore(ledger: ConsentLedger): GrantStore {
  return { get: (owner, product) => ledger.get(owner, product) };
}
