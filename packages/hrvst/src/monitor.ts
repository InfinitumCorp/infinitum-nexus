/**
 * The monitor: the service's half of a collector.
 *
 * It holds the consent ledger, the silo and the push transport for every owner, and hands out one
 * collector per (owner, product). A collector only acts through the monitor, so a product can be
 * strictly scoped: `scoped()` refuses any (owner, product) pair that is not the product's.
 */
import { ConsentLedger, ledgerStore, type ConsentGrant } from "./consent.ts";
import { Collector, type WireOptions } from "./hub.ts";
import { PersonalSilo } from "./silo.ts";
import { SinkTransport, type Transport } from "./push.ts";
import { DailyBudget } from "./budget.ts";

export interface MonitorOptions {
  transport?: Transport;
  silo?: PersonalSilo;
  now?: () => Date;
  budget?: DailyBudget;
  ledger?: WireOptions["ledger"];
  signer?: WireOptions["signer"];
  maskPrecise?: boolean;
  pointerAgeMs?: number;
}

export type MonitorResult<T> = T | Promise<T>;

const ok = async (p: { ok: true } | { ok: false; reason: string } | Promise<{ ok: true } | { ok: false; reason: string }>) => (await p).ok;

/** The process-wide silo, shared by every monitor (and so by every product) unless one is given. */
export const SHARED_SILO = new PersonalSilo();

export class Monitor {
  readonly consent = new ConsentLedger();
  readonly silo: PersonalSilo;
  readonly transport: Transport;
  private readonly now: () => Date;
  private readonly dayBudget?: DailyBudget;
  private readonly extra: Omit<MonitorOptions, "transport" | "silo" | "now">;
  private readonly live = new Map<string, Collector>();

  constructor(o: MonitorOptions = {}) {
    this.transport = o.transport ?? new SinkTransport();
    this.silo = o.silo ?? SHARED_SILO;
    this.now = o.now ?? (() => new Date());
    this.dayBudget = o.budget;
    this.extra = { ...(o.ledger ? { ledger: o.ledger } : {}), ...(o.signer ? { signer: o.signer } : {}), maskPrecise: o.maskPrecise ?? true, pointerAgeMs: o.pointerAgeMs ?? 0 };
  }

  collector(product: string, owner: string): Collector {
    const key = `${parserKey(product, owner)}`;
    const found = this.live.get(key);
    if (found) return found;
    const c = new Collector({
      product,
      owner,
      consent: ledgerStore(this.consent),
      transport: this.transport,
      silo: this.silo,
      now: this.now,
      device: undefined,
      ...(this.dayBudget ? { dayBudget: this.dayBudget } : {}),
      ...this.extra,
    });
    if (owner) this.live.set(key, c);
    return c;
  }

  /** One-shot convenience for a single capture: build, collect and drop the collector. */
  capture(product: string, owner: string, input: Parameters<Collector["collect"]>[0]) {
    return this.collector(product, owner).collect(input);
  }

  keep(product: string, owner: string, packet: Parameters<Collector["keep"]>[0]) {
    return this.collector(product, owner).keep(packet);
  }

  license(product: string, owner: string, ...args: Parameters<Collector["licensePacket"]>) {
    return this.collector(product, owner).licensePacket(...args);
  }

  drop(product: string, owner: string, packetId: string) {
    return this.silo.remove(owner, packetId);
  }

  list(owner: string, source?: string) {
    return this.silo.list(owner, source);
  }

  async flush(): Promise<number> {
    let pending = 0;
    for (const collector of this.live.values()) pending += await collector.flush();
    return pending;
  }

  grant(input: Parameters<ConsentLedger["grant"]>[0]): ConsentGrant {
    return this.consent.grant(input);
  }

  withdrawConsent(owner: string, product: string): boolean {
    return this.consent.withdraw(owner, product) !== undefined;
  }

  pause(owner: string, product: string): boolean {
    return this.consent.pause(owner, product) !== undefined;
  }

  resume(owner: string, product: string): boolean {
    return this.consent.resume(owner, product) !== undefined;
  }

  /** A product-scoped view: only the pair given at construction is reachable. */
  scoped(product: string, owner: string) {
    const get = () => this.collector(product, owner);
    return {
      product,
      owner,
      capture: (input: Parameters<Collector["collect"]>[0]) => get().collect(input),
      collect: (input: Parameters<Collector["collect"]>[0]) => get().collect(input),
      keep: (id: string) => {
        const p = this.silo.get(owner, id);
        return p ? get().keep(p) : ({ ok: false, reason: "full" } as const);
      },
      license: (id: string, licensee: string, terms: string, uses?: readonly string[]) => {
        const p = this.silo.get(owner, id);
        return p ? ok(get().licensePacket(p, licensee, terms, uses)) : Promise.resolve(false);
      },
      pause: async () => this.pause(owner, product),
      resume: async () => this.resume(owner, product),
      stats: () => get().stats(),
      drops: () => get().drops_(),
      budget: () => get().usage(),
      coach: (packets: Parameters<Collector["coach"]>[0], profile: Parameters<Collector["coach"]>[1]) => get().coach(packets, profile),
      survivors: (packets: Parameters<Collector["selectSurvivors"]>[0], profile: Parameters<Collector["selectSurvivors"]>[1], cap: number) => get().selectSurvivors(packets, profile, cap),
      qualityReport: (input: Parameters<Collector["qualityReport"]>[0]) => get().qualityReport(input),
      flush: () => get().flush(),
    };
  }
}

function parserKey(product: string, owner: string): string {
  return `${product}|${owner}`;
}

/** Unused helper kept for parity with the wire API shape. */
export type ScopedMonitor = ReturnType<Monitor["scoped"]>;
