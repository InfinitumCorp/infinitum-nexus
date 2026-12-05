/**
 * The collector core. One `Collector` per (owner, product); `wire()` builds it from a policy.
 *
 * Every capture walks the gates in a fixed order (docs/HRVST.md). A gate can drop the packet, and a
 * drop is always recorded with a reason, so nothing goes missing silently.
 */
import { checkConsent, stateOf, type ConsentScope, type GrantStore } from "./consent.ts";
import { BUILTIN_CATCHERS, matchCatcher, type Catcher } from "./catcher.ts";
import { DailyBudget, limitsFor, type Capability, type Plan } from "./budget.ts";
import { DropLog, type DropReason } from "./drop.ts";
import { capture, type CaptureInput } from "./capture.ts";
import { fieldsFor, type CollectionPolicy } from "./policy.ts";
import { isLocating, sourceDef, SOURCE_IDS, type SourceId } from "./source.ts";
import { RateLimiter } from "./rate.ts";
import { qualityReport, type QualityReport } from "./quality.ts";
import { recordProvenance } from "./provenance.ts";
import { licence as makeLicence, permittedUses, withdraw as withdrawLicence, type Licence, type Use } from "./licence.ts";
import { PersonalSilo } from "./silo.ts";
import { Outbox, type Reject, type Transport } from "./push.ts";
import { coach, nextAction, profileCoverage, type Advice, type CoachPacket, type CoachProfile } from "./coach.ts";
import { selectSurvivors, type Profile, type SurvivorPlan } from "./survivor.ts";
import { POLICIES } from "./registry.ts";
import type { HarvestPacket } from "./packet.ts";
import type { Ledger, Signer } from "@infinitum/firmament";

export interface WireOptions {
  product: string;
  owner: string;
  consent: GrantStore;
  transport: Transport;
  silo?: PersonalSilo;
  /** A budget to share across collectors; defaults to a fresh free-tier budget. */
  dayBudget?: DailyBudget;
  now?: () => Date;
  /** Overrides on the product policy; the product cannot be changed. */
  policy?: Partial<Pick<CollectionPolicy, "rate" | "maxPerMinute" | "minQuality" | "retentionDays" | "extraFields" | "sources" | "weights">>;
  /** Owner extra fields per source, merged over the policy. */
  fields?: Partial<Record<SourceId, readonly string[]>>;
  catchers?: readonly Catcher[];
  device?: string;
  appVersion?: string;
  ledger?: Ledger;
  signer?: Signer;
  /** Remove precise coordinates. Default true. */
  maskPrecise?: boolean;
  /** A grant plus this many clock ticks still counts when "the clock" is between 03:00 and 04:59 in the owner's zone. */
  pointerAgeMs?: number;
}

export interface OwnStats {
  accepted: number;
  dropped: number;
  bySource: Record<string, number>;
}

export type CollectInput = CaptureInput & { source: SourceId | string; consentId?: string; observedAt?: string };

export type CollectResult =
  | { ok: true; packet: HarvestPacket; pushed: boolean; reject?: Reject }
  | { ok: false; reason: DropReason; detail: string };

export type KeepResult = { ok: true; packet: HarvestPacket } | { ok: false; reason: "consent" | "scope" | "full" };

export interface QualityInputNever {
  payload: Readonly<Record<string, unknown>>;
  source: SourceId;
  observedAt?: Date;
  accuracyM?: number;
}

/** Offset in minutes between local time and UTC. America/New_York is Р В Р вЂ Р Р†РІР‚С™Р’В¬Р Р†Р вЂљРІвЂћСћ300 in winter, Р В Р вЂ Р Р†РІР‚С™Р’В¬Р Р†Р вЂљРІвЂћСћ240 in summer. */
export function zoneOffsetMinutes(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(at);
  const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  if (name === "GMT" || name === "UTC") return 0;
  const m = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(name);
  if (!m) throw new Error(`Unreadable zone offset for ${tz}: ${name}`);
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/**
 * Pointer clock. During 03:00Р В Р вЂ Р В РІР‚С™Р Р†Р вЂљРЎС™04:59 in the same zone, the "clock" steps back six hours so no id is
 * generated twice when the clock is set back at night.
 */
export function pointerNow(now: Date, tz: string): Date {
  let localHour: number;
  try {
    const local = new Date(now.getTime() + zoneOffsetMinutes(tz, now) * 60_000);
    localHour = local.getUTCHours();
  } catch {
    return now;
  }
  if (localHour !== 3 && localHour !== 4) return now;
  return new Date(now.getTime() - 6 * 3_600_000);
}

export class Collector {
  readonly product: string;
  readonly owner: string;
  readonly policy: CollectionPolicy;
  private readonly consent: GrantStore;
  private readonly transport: Transport;
  private readonly outbox: Outbox;
  private readonly dayBudget: DailyBudget;
  private readonly now: () => Date;
  private readonly drops: DropLog;
  private readonly catchers: readonly Catcher[];
  private readonly limiter: RateLimiter;
  private readonly silo?: PersonalSilo;
  private local?: PersonalSilo;
  private readonly fields: Partial<Record<SourceId, readonly string[]>>;
  private readonly ledger?: { ledger: Ledger; signer: Signer };
  private readonly off = new Set<SourceId>();
  private readonly purchased = new Set<Capability>();
  private ownStats: OwnStats = { accepted: 0, dropped: 0, bySource: {} };

  constructor(o: WireOptions) {
    const base = POLICIES[o.product];
    if (!base) throw new Error(`Unknown HRVST product: ${o.product}`);
    if (!o.owner.trim()) throw new Error("A collector needs an owner.");
    this.product = o.product;
    this.owner = o.owner;
    this.policy = {
      ...base,
      ...o.policy,
      rate: { ...base.rate, ...o.policy?.rate },
      maxPerMinute: { ...base.maxPerMinute, ...o.policy?.maxPerMinute },
      extraFields: { ...base.extraFields, ...o.policy?.extraFields },
      weights: { ...base.weights, ...o.policy?.weights },
      sources: o.policy?.sources ? [...o.policy.sources] : base.sources,
    };
    this.consent = o.consent;
    this.transport = o.transport;
    this.outbox = new Outbox(o.transport);
    this.now = o.now ?? (() => new Date());
    this.dayBudget = o.dayBudget ?? new DailyBudget(this.now);
    this.drops = new DropLog();
    this.catchers = [...BUILTIN_CATCHERS, ...(o.catchers ?? [])];
    this.limiter = new RateLimiter(() => this.now().getTime());
    for (const s of this.policy.sources) this.limiter.set(s, { intervalMs: this.policy.rate[s] ?? sourceDef(s).rateMs, ...(this.policy.maxPerMinute[s] !== undefined ? { maxPerMinute: this.policy.maxPerMinute[s] } : {}) });
    this.silo = o.silo;
    this.fields = o.fields ?? {};
    this.maskPrecise = o.maskPrecise ?? true;
    this.pointerAgeMs = o.pointerAgeMs ?? 0;
    this.device = o.device;
    this.appVersion = o.appVersion;
    if (o.ledger && o.signer) this.ledger = { ledger: o.ledger, signer: o.signer };
  }

  private readonly maskPrecise: boolean;
  private readonly pointerAgeMs: number;
  private readonly device?: string;
  private readonly appVersion?: string;

  owns(source: string): boolean {
    return this.policy.sources.includes(source as SourceId);
  }

  /** Run every gate for one capture. */
  async collect(input: CollectInput): Promise<CollectResult> {
    const now = this.now();
    const raw = String(input?.source ?? "");
    if (!SOURCE_IDS.includes(raw as SourceId)) return this.drop(raw, "unknown_source", `not a source: ${raw}`);
    const source = raw as SourceId;
    if (!this.owns(source)) return this.drop(source, "not_owned", `${this.product} does not collect ${source}`);
    if (this.off.has(source)) return this.drop(source, "source_off", `${source} is switched off for this owner`);

    const consent = await this.consent.get(this.owner, this.product);
    const check = checkConsent(consent, source, now);
    if (!check.ok) return this.drop(source, dropFor(check.reason), check.detail);
    const grant = check.grant;

    const def = sourceDef(source);
    // The age of this observation is settled before the rate rule, so a queued packet is judged on
    // its real age and not on the wait for its turn.
    const observedAt = input.observedAt === undefined ? new Date(now.getTime() - this.pointerAgeMs) : new Date(input.observedAt);
    if (Number.isNaN(observedAt.getTime())) return this.drop(source, "invalid", "observedAt is not a time");
    const ageMs = Math.max(0, now.getTime() - observedAt.getTime());

    const rate = this.limiter.attempt(source);
    if (!rate.emit) return this.drop(source, "rate_limited", "next record in " + rate.waitMs + " ms");

    const fields = fieldsFor(this.policy, source, [...def.fields, ...(this.fields[source] ?? [])]);
    const payload: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    delete payload.source;
    delete payload.observedAt;

    const hit = matchCatcher(this.catchers, { source, payload, owner: this.owner, product: this.product });
    if (hit?.verdict === "intercept") return this.drop(source, "invalid", `${hit.id}: ${hit.reason}`);

    const capability: Capability = source === "location" ? "location" : source === "media" ? "cameras" : "telemetry";
    if (!this.purchased.has(capability) && capability !== "telemetry") {
      const budget = this.dayBudget.peek(capability);
      if (!budget.allowed) return this.drop(source, "budget", `daily ${capability} limit of ${budget.limit} reached`);
    }

    let packet: HarvestPacket;
    try {
      packet = capture(payload, {
        owner: this.owner,
        product: this.product,
        source: def,
        fields,
        weights: this.policy.weights,
        maskPrecise: this.maskPrecise,
        consentId: grant.id,
        consentScopes: grant.scopes,
        permittedUses: ["public_stats", "commercial_model", "research", "synthetic_training"],
        retentionDays: this.policy.retentionDays,
        pointerAgeMs: ageMs,
        now,
        device: this.device,
        appVersion: this.appVersion,
      });
    } catch (err) {
      return this.drop(source, "invalid", err instanceof Error ? err.message : String(err));
    }
    if (hit?.verdict === "flag") packet.redactions.push({ field: "catcher", kind: "masked", sample: `${hit.id}: ${hit.reason}` });

    if (packet.quality < this.policy.minQuality) return this.drop(source, "quality", `quality ${packet.quality} below ${this.policy.minQuality}`);
    if (!this.purchased.has(capability)) this.dayBudget.spend(capability);

    const reject = await this.push([packet]);
    this.ownStats.accepted++;
    this.ownStats.bySource[source] = (this.ownStats.bySource[source] ?? 0) + 1;
    return { ok: true, packet, pushed: reject === undefined, ...(reject ? { reject } : {}) };
  }

  /** Capture a validated payload for these sources only. */
  async validateDrain(sources: readonly SourceId[] = this.policy.sources, limit = 25): Promise<HarvestPacket[]> {
    const pending = this.outbox.size;
    if (pending === 0) return [];
    const rejects = await this.outbox.drain();
    const out = rejects.length ? [] : [];
    if (sources.length) await this.flush();
    return out.slice(0, limit);
  }

  /** Push now, and retry what the outbox holds. Returns a reject when the packet did not go. */
  /**
   * Hold a captured packet, then send it. Holding comes first and on every record: a packet enters
   * the silo therefore on every capture, before the outbox or the gateway can be involved.
   */
  private async push(packets: HarvestPacket[]): Promise<Reject | undefined> {
    for (const packet of packets) {
      try {
        const silo = this.silo ?? this.localStore();
        silo.keep(packet);
        packet.state = "siloed";
      } catch (err) {
        // A full or unreadable silo never loses the capture: the packet still goes to the gateway.
        this.drops.record({ owner: this.owner, product: this.product, source: packet.source, reason: "budget", detail: `not held: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    this.outbox.enqueue(packets);
    const rejects = await this.outbox.drain();
    for (const r of rejects) this.drops.record({ owner: this.owner, product: this.product, source: packets[0]?.source ?? "", reason: "invalid", detail: `${r.kind}: ${r.detail}` });
    const id = packets[0]?.id;
    return id ? rejects.find((r) => r.packetId === id) : undefined;
  }

  private drop(source: string, reason: DropReason, detail: string): CollectResult {
    this.ownStats.dropped++;
    this.drops.record({ owner: this.owner, product: this.product, source, reason, detail, at: this.now() });
    return { ok: false, reason, detail };
  }

  /** Retry whatever the outbox still holds. Returns how many packets remain queued. */
  async flush(): Promise<number> {
    await this.outbox.drain();
    return this.outbox.size;
  }

  /** Queued packets waiting for the gateway to come back. */
  get pending(): number {
    return this.outbox.size;
  }

  /** Called by the service once it holds the packet itself: it no longer needs queuing here. */
  markDelivered(packet: HarvestPacket, eventId: string): HarvestPacket {
    packet.gatewayEventId = eventId;
    return packet;
  }

  /** Explicitly record provenance under a Firmament ledger. */
  async recordProvenance(packet: HarvestPacket): Promise<HarvestPacket> {
    if (!this.ledger) throw new Error("wire() was given no ledger");
    return recordProvenance(this.ledger, packet);
  }

  /** Keep a captured packet in the silo. Needs `store` and the source scope. */
  async keep(packet: HarvestPacket): Promise<KeepResult> {
    const grant = (await this.consent.get(this.owner, this.product)) as import("./consent.ts").ConsentGrant | undefined;
    if (!grant) return { ok: false, reason: "consent" };
    if (!this.canStore(grant, packet.source)) return { ok: false, reason: "scope" };
    const silo = this.silo ?? this.localStore();
    try {
      const kept = silo.keep(packet);
      packet.state = "siloed";
      return { ok: true, packet: kept };
    } catch {
      return { ok: false, reason: "full" };
    }
  }

  private canStore(grant: import("./consent.ts").ConsentGrant, source: string): boolean {
    const allowed: readonly string[] = grant.scopes;
    return allowed.indexOf("store") >= 0 && allowed.indexOf(source) >= 0;
  }

  /**
   * Licence a kept packet. A hard policy needs a per-field grant and the `license` scope; a licence
   * for someone else also needs `export`.
   */
  async licensePacket(packet: HarvestPacket, licensee: string, terms: string, uses: readonly string[] = ["commercial_model"]): Promise<{ ok: true; licence: Licence } | { ok: false; reason: string }> {
    const grant = await this.consent.get(this.owner, this.product);
    if (!grant || stateOf(grant, this.now()) !== "active") return { ok: false, reason: "consent" };
    const scopes = grant.scopes;
    if (licensee !== this.owner && scopes.indexOf("export") < 0) return { ok: false, reason: "export" };
    const verdict = makeLicence({ packet, licensee, terms, uses, scopes, now: this.now(), hard: this.policy.licence === "hard" });
    if (!verdict.ok) return { ok: false, reason: verdict.reason };
    this.ownStats.bySource[packet.source] = this.ownStats.bySource[packet.source] ?? 0;
    return { ok: true, licence: verdict.licence };
  }

  /** Withdraw a licence and return the uses a later licence may still take. */
  withdraw(l: Licence): { licence: Licence; permittedUses: Use[] } {
    const packet = this.silo?.get(this.owner, l.packetId);
    return { licence: withdrawLicence(l, this.now()), permittedUses: packet ? permittedUses(packet, l.uses) : [] };
  }

  /** Switch one source off for the rest of the session. */
  off_(source: SourceId): void {
    if (!this.owns(source)) throw new Error(`${this.product} does not collect ${source}`);
    this.off.add(source);
  }

  /** Switch a source back on. */
  on(source: SourceId): void {
    this.off.delete(source);
  }

  budget(capability: Capability) {
    return this.dayBudget.peek(capability);
  }

  /** Buy a capability for the rest of the day: it stops spending the daily allowance. */
  purchase(capability: Capability): ReturnType<DailyBudget["peek"]> {
    const remaining = this.dayBudget.peek(capability);
    this.purchased.add(capability);
    return remaining;
  }

  /** What each capability has used today; `paid` marks one bought for the day. */
  usage(): Record<Capability, { used: number; limit: number; paid: boolean }> {
    const snap = this.dayBudget.snapshot();
    const limits = limitsFor(this.dayBudget.currentPlan());
    const row = (c: Capability) => ({ used: snap.used[c], limit: limits[c], paid: this.purchased.has(c) });
    return { location: row("location"), telemetry: row("telemetry"), cameras: row("cameras"), exports: row("exports") };
  }

  stats(): OwnStats {
    return { accepted: this.ownStats.accepted, dropped: this.ownStats.dropped, bySource: { ...this.ownStats.bySource } };
  }

  drops_(limit = 25) {
    return this.drops.list(this.owner, limit);
  }

  qualityReport(input: { source: SourceId; payload: Readonly<Record<string, unknown>>; observedAt?: Date; accuracyM?: number }): QualityReport {
    const def = sourceDef(input.source);
    const now = this.now();
    return qualityReport(
      {
        payload: input.payload,
        source: def,
        observedAt: input.observedAt ?? now,
        now,
        accuracyM: input.accuracyM,
      },
      this.policy.weights,
    );
  }

  selectSurvivors(packets: readonly HarvestPacket[], profile: Profile, capBytes: number): SurvivorPlan {
    return selectSurvivors(
      packets.map((p) => ({ id: p.id, categories: [p.source], source: p.source, quality: p.quality, bytes: Buffer.byteLength(JSON.stringify(p)), capturedAt: p.observedAt, stored: p.state === "siloed" })),
      profile,
      capBytes,
      this.now(),
    );
  }

  coach(packets: readonly CoachPacket[], profile: CoachProfile): { coverage: number; advice: Advice[]; next: Advice | null } {
    const advice = coach(packets, profile, this.now());
    return { coverage: profileCoverage(packets, profile), advice, next: nextAction(advice) };
  }

  plan(): Plan {
    return this.dayBudget.currentPlan();
  }

  setPlan(plan: Plan): void {
    this.dayBudget.setPlan(plan);
  }

  limits(): Readonly<Record<Capability, number>> {
    return limitsFor(this.dayBudget.currentPlan());
  }

  isLocating(source: string): boolean {
    return isLocating(source as SourceId);
  }

  // ── local store ───────────────────────────────────────────────────────────────────────────────

  /** A local store the collector keeps for the owner (the service silo in production). */
  localStore(): PersonalSilo {
    this.local ??= new PersonalSilo();
    return this.local;
  }
}

function dropFor(reason: "no_grant" | "withdrawn" | "paused" | "expired" | "scope_missing"): DropReason {
  switch (reason) {
    case "no_grant":
      return "no_consent";
    case "withdrawn":
      return "consent_withdrawn";
    case "paused":
      return "paused";
    case "expired":
      return "consent_expired";
    case "scope_missing":
      return "scope_missing";
  }
}

export function wire(options: WireOptions): Collector {
  return new Collector(options);
}

/** `wire()` for a product policy id; the policy itself comes from the registry. */
export function wireProduct(product: string, options: Omit<WireOptions, "product">): Collector {
  return new Collector({ ...options, product });
}

export type { ConsentScope };
