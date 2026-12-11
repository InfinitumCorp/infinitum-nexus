/**
 * Accounts the collector is entitled to read for one owner.
 *
 * An exchange licence is only honest if it says where the data came from, so every connected account
 * names its source class and when it was checked. A revoked or stale account stops collecting.
 */
import type { SourceId } from "./source.ts";

export type AccountProvider = "cumulus-mail" | "cumulus-cloud" | "spectre" | "scalvs" | "architect" | "metatron" | "hrvst";
export type AccountState = "connected" | "revoked" | "stale";

export interface ConnectedAccount {
  id: string;
  provider: AccountProvider;
  owner: string;
  state: AccountState;
  sources: readonly SourceId[];
  connectedAt: string;
  checkedAt: string;
  label?: string;
}

export interface ConnectInput {
  provider: AccountProvider;
  owner: string;
  sources: readonly SourceId[];
  label?: string;
  now?: Date;
}

/** Accounts not re-checked within this window are stale and stop collecting. */
export const STALE_AFTER_MS = 7 * 86_400_000;

export class AccountRegistry {
  private readonly accounts = new Map<string, ConnectedAccount>();

  connect(input: ConnectInput): ConnectedAccount {
    if (!input.owner.trim()) throw new Error("A connected account needs an owner.");
    if (input.sources.length === 0) throw new Error("A connected account needs at least one source.");
    const now = input.now ?? new Date();
    const account: ConnectedAccount = {
      id: `acc_${input.provider}_${this.accounts.size + 1}`,
      provider: input.provider,
      owner: input.owner,
      state: "connected",
      sources: [...input.sources],
      connectedAt: now.toISOString(),
      checkedAt: now.toISOString(),
      ...(input.label ? { label: input.label } : {}),
    };
    this.accounts.set(account.id, account);
    return account;
  }

  check(id: string, now = new Date()): boolean {
    const a = this.accounts.get(id);
    if (!a) return false;
    this.accounts.set(id, { ...a, checkedAt: now.toISOString(), state: "connected" });
    return true;
  }

  revoke(id: string): boolean {
    const a = this.accounts.get(id);
    if (!a) return false;
    this.accounts.set(id, { ...a, state: "revoked" });
    return true;
  }

  /** Recompute staleness against a clock. Stale accounts keep their record but stop collecting. */
  sweep(now = new Date()): ConnectedAccount[] {
    const changed: ConnectedAccount[] = [];
    for (const [id, a] of this.accounts) {
      if (a.state === "revoked") continue;
      const stale = now.getTime() - Date.parse(a.checkedAt) > STALE_AFTER_MS;
      if (stale !== (a.state === "stale")) {
        const next: ConnectedAccount = { ...a, state: stale ? "stale" : "connected" };
        this.accounts.set(id, next);
        changed.push(next);
      }
    }
    return changed;
  }

  list(owner: string): ConnectedAccount[] {
    return [...this.accounts.values()].filter((a) => a.owner === owner);
  }

  /** Accounts that may still collect for this source. */
  usable(owner: string, source: SourceId): ConnectedAccount[] {
    return this.list(owner).filter((a) => a.state === "connected" && a.sources.includes(source));
  }

  export(): ConnectedAccount[] {
    return structuredClone([...this.accounts.values()]);
  }

  import(accounts: readonly ConnectedAccount[]): void {
    this.accounts.clear();
    for (const a of accounts) this.accounts.set(a.id, structuredClone(a));
  }
}
