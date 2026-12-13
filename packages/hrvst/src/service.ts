/**
 * The service. Every collector a product app runs is one of these.
 *
 * It joins the core to real delivery: one monitor (consent, silo, gateway transport), the collector
 * push API, the live ticker for whatever sources the product started, pointer timestamps and a
 * product credential minted from the guard. Nothing here is a browser: a product calls a method.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { LatLon } from "@infinitum/sense";
import { SOURCE_IDS, isSourceId, type SourceId } from "./source.ts";
import type { DropReason } from "./drop.ts";
import type { Geofence } from "./location.ts";
import type { Fix } from "./location.ts";
import type { SensorKind } from "./sensor.ts";
import type { MediaPayload } from "./media.ts";
import { createAgent, type Agent, type AgentRoute } from "./agent.ts";
import type { BrowserVitals } from "./telemetry.ts";
import { AccountRegistry, type AccountProvider, type ConnectedAccount } from "./account.ts";
import { ConsentLedger } from "./consent.ts";
import { DropLog } from "./drop.ts";
import { Monitor, SHARED_SILO, type ScopedMonitor } from "./monitor.ts";
import { Pipeline, type Collection, type PipelineSource } from "./collect.ts";
import { HttpTransport, SinkTransport, type Transport } from "./push.ts";
import { PersonalSilo, SiloFullError } from "./silo.ts";
import { watchPresence } from "./source-live.ts";
import { createGuard, ROUTES } from "./guard.ts";
import { loadState, saveState, vaultPath } from "./persist.ts";
import { WIRE, type WiredProduct } from "./products.ts";
import { POLICIES } from "./registry.ts";
import type { Plan } from "./budget.ts";
import type { HarvestPacket } from "./packet.ts";
import type { Collector } from "./hub.ts";
import { readVitalsFile } from "./vitals.ts";
import { mintWatcher } from "./livesync.ts";
import { accept, CoinBook, dropCab } from "./coin.ts";

export interface ServiceOptions {
  owner: string;
  product: string;
  dataDir?: string;
  monitor?: Monitor;
  clock?: () => Date;
  tickMs?: number;
  transport?: Transport;
  /** Bearer token for the collector API. Without it only keys minted by `guard_for` are accepted. */
  token?: string;
}

export interface Stats {
  lab: "A";
  product: string;
  owners: number;
  sources: number;
  started: boolean;
  paused: number;
  pending: number;
}

export interface Props {
  vitalsFile?: string;
  tabCount: number;
  visibleTabs: number;
  cwd: string;
}

/** The snapshot a product hands over on open: which owners, which windows, which product. */
export interface Desk {
  dataDir?: string;
  owners: string;
  product?: string;
  windows?: string;
}

export class ExpiredError extends Error {
  readonly product: string;

  constructor(product: string) {
    super(`${product} is not live; start it again`);
    this.name = "ExpiredError";
    this.product = product;
  }
}

const PRODUCTS = Object.keys(POLICIES);

export class SurveillanceService {
  readonly owner: string;
  readonly product: string;
  readonly clock: () => Date;
  readonly props: Props;
  readonly monitor: Monitor;
  private readonly dataDir?: string;
  private readonly tickMs: number;
  private readonly monitorOwned: boolean;
  private readonly accounts = new AccountRegistry();
  private readonly pipeline: Pipeline;
  private readonly drops = new DropLog(500);
  private readonly guard = createGuard();
  private readonly token?: string;
  private readonly q: unknown[] = [];
  private readonly counters: Record<string, number> = {};
  private tracked = false;
  private readonly startedAt: number;
  private readonly permitted = new Set<SourceId>(SOURCE_IDS);
  private watcher?: Agent;
  private socket: Server | undefined;
  private paused = 0;
  private started = false;
  private cleaned = false;

  constructor(o: ServiceOptions) {
    if (!o.owner.trim()) throw new Error("A service needs an owner");
    if (!PRODUCTS.includes(o.product)) throw new Error(`Unknown product: ${o.product}`);
    this.owner = o.owner;
    this.product = o.product;
    this.clock = o.clock ?? (() => new Date());
    this.dataDir = o.dataDir;
    this.tickMs = o.tickMs ?? 15_000;
    this.token = o.token?.trim() || undefined;
    this.monitorOwned = !o.monitor;
    const secret = o.dataDir === undefined ? undefined : readSecret(join(o.dataDir, "silo.key"));
    this.monitor =
      o.monitor ??
      new Monitor({
        transport: o.transport ?? new SinkTransport(),
        silo: secret ? new PersonalSilo(undefined, secret) : SHARED_SILO,
        now: this.clock,
        pointerAgeMs: minuteInZone(this.clock(), o.owner) ? 30_000 : 0,
      });
    this.props = { tabCount: 0, visibleTabs: 0, cwd: process.cwd() };
    this.pipeline = new Pipeline({ sources: this.flows(), intervalMs: this.tickMs });
    this.startedAt = Date.now();
  }

  /** Which product, which owner, which windows. Windows is the watch list, not a copy of the DOM. */
  desk(): Desk {
    return { product: this.product, owners: this.owner, windows: this.windowsJoined() };
  }

  windowsJoined(): string {
    return this.props.vitalsFile ? "vitals" : "";
  }

  /** The scoped collector this service hands every capture to. */
  scoped(): ScopedMonitor {
    return this.monitor.scoped(this.product, this.owner);
  }

  private flows(): PipelineSource[] {
    const p = this.props;
    return [
      {
        id: "browser_vitals",
        read() {
          if (!p.vitalsFile) return null;
          const v: BrowserVitals | null = readVitalsFile(p.vitalsFile.replace(/\.json$/i, ""));
          return v ? { ...v } : null;
        },
      },
    ];
  }

  /** Open a window: remember where vitals are written and start the ticker. */
  watch(base?: string): void {
    this.props.vitalsFile = base ? base.replace(/\.json$/i, "") + ".json" : undefined;
    this.started = true;
    this.pipeline.start(this.monitor, this.product, this.owner);
  }

  attachWatcher(file: string, owner = this.owner): Agent {
    this.watcher = watchPresence(file, owner);
    return this.watcher;
  }

  /** Which sources this product runs, minus the ones the owner switched off. */
  flowsReport(): SourceId[] {
    return this.pipeline.sources_.map((s) => s.id).filter((id) => this.permitted.has(id));
  }

  async tick(): Promise<{ source: SourceId; result: Collection | null }[]> {
    const results = await this.pipeline.tick(this.monitor, this.product, this.owner);
    for (const r of results) if (r.result) this.counters[r.source] = (this.counters[r.source] ?? 0) + 1;
    return results;
  }

  stats(): Stats {
    return {
      lab: "A",
      product: this.product,
      owners: this.monitor.consent.forOwner(this.owner).length,
      sources: this.permitted.size,
      started: this.started,
      paused: this.paused,
      pending: this.q.length,
    };
  }

  isStarted(): boolean {
    return this.started;
  }

  isGone(): boolean {
    return this.cleaned;
  }

  // ── owner and consent ───────────────────────────────────────────────────────────────────────

  /**
   * Grant HRVST for this owner and product. Without explicit scopes every source this product owns
   * is granted; the base scopes and `license`/`train` come from the ledger.
   */
  consent(product = this.product, scopes?: string[]): ReturnType<ConsentLedger["grant"]> {
    const wanted = product === this.product ? this.productPolicy().sources : [];
    return this.monitor.consent.grant({ owner: this.owner, product, scopes: (scopes as never) ?? (wanted as never), now: this.clock() });
  }

  private productPolicy() {
    return POLICIES[this.product];
  }

  withdrawConsent(product = this.product): boolean {
    return this.monitor.consent.withdraw(this.owner, product) !== undefined;
  }

  pause(source?: SourceId): void {
    if (source) {
      if (!isSourceId(source)) throw new Error(`Unknown source: ${source}`);
      this.permitted.delete(source);
    } else this.paused += 1;
  }

  resume(source?: SourceId): void {
    if (source) {
      if (!isSourceId(source)) throw new Error(`Unknown source: ${source}`);
      this.permitted.add(source);
    } else this.paused = Math.max(0, this.paused - 1);
  }

  // ── accounts ───────────────────────────────────────────────────────────────────────────────

  connect(provider: AccountProvider, sources: SourceId[], label?: string): ConnectedAccount {
    for (const s of sources) if (!isSourceId(s)) throw new Error(`Unknown source: ${s}`);
    return this.accounts.connect({ provider, owner: this.owner, sources, label, now: this.clock() });
  }

  disconnect(id: string): boolean {
    return this.accounts.revoke(id);
  }

  accounts_(): ConnectedAccount[] {
    return this.accounts.list(this.owner);
  }

  /** Captures this window has accepted, by source. */
  counts(): Record<string, number> {
    return { ...this.counters };
  }

  /** The sources still switched on for this window. */
  permittedSources(): ReadonlySet<SourceId> {
    return this.permitted;
  }

  /** True when this product collects that source at all. */
  ownsSource(source: string): boolean {
    return (POLICIES[this.product].sources as readonly string[]).includes(source);
  }

  // ── capture ────────────────────────────────────────────────────────────────────────────────

  ensure(product: string): void {
    if (this.cleaned) throw new Error("The service was closed");
    if (product !== this.product && !PRODUCTS.includes(product)) throw new ExpiredError(product);
  }

  async vitals(v: BrowserVitals, product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("browser_vitals", { ...v });
  }

  async fix(f: Fix, product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("location", { ...f });
  }

  async sensor(kind: SensorKind, value: number, product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("sensor", { kind, value });
  }

  async media(payload: MediaPayload, product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("media", payload);
  }

  async activity(feature: string, action: string, product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("app_activity", { feature, action });
  }

  async fence(fence: Geofence, event: "enter" | "exit", product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("geofence", { zone: fence.label, event });
  }

  async mail(direction: string, senderDomain: string, recipientCount: number, sizeBytes: number, product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("mail_metadata", { direction, senderDomain, recipientCount, sizeBytes });
  }

  async forecast(features: Record<string, number>, target: string, product = this.product): Promise<Collection> {
    this.ensure(product);
    return this.run("forecast_feature", { features, target });
  }

  /** The window's own collector, with every capture counted even when called directly. */
  collector(): Collector {
    const c = this.monitor.collector(this.product, this.owner);
    if (this.tracked) return c;
    this.tracked = true;
    const collect = c.collect.bind(c);
    c.collect = async (input) => {
      const r = await collect(input);
      if (r.ok) this.counters[r.packet.source] = (this.counters[r.packet.source] ?? 0) + 1;
      else this.drops.record({ owner: this.owner, product: this.product, source: String(input?.source ?? ""), reason: r.reason, detail: r.detail, at: this.clock() });
      return r;
    };
    return c;
  }

  private async run(source: SourceId, payload: Record<string, unknown>): Promise<Collection> {
    const r = await this.monitor.capture(this.product, this.owner, { source, ...payload });
    if (r.ok) {
      this.counters[source] = (this.counters[source] ?? 0) + 1;
      // The collector held the packet already; report whether the silo really has it.
      const held = this.monitor.silo.get(this.owner, r.packet.id) !== undefined;
      return { ok: true, packetId: r.packet.id, quality: r.packet.quality, held };
    }
    this.drops.record({ owner: this.owner, product: this.product, source, reason: r.reason, detail: r.detail, at: this.clock() });
    return { ok: false, reason: r.reason, detail: r.detail };
  }

  // ── packets ────────────────────────────────────────────────────────────────────────────────

  async keep(id: string): Promise<boolean> {
    const packet = this.packet(id);
    return (await this.monitor.keep(this.product, this.owner, packet)).ok;
  }

  release(id: string): boolean {
    return this.monitor.drop(this.product, this.owner, id);
  }

  async license(id: string, licensee: string, terms = "CDAT-commercial-1y", uses: string[] = ["commercial_model"]) {
    const packet = this.packet(id);
    return this.monitor.license(this.product, this.owner, packet, licensee, terms, uses);
  }

  packet(id: string) {
    const p = this.monitor.silo.get(this.owner, id);
    if (!p) throw new Error(`No packet ${id}`);
    return p;
  }

  list(source?: string) {
    return this.monitor.list(this.owner, source);
  }

  report() {
    const packets = this.list();
    return this.monitor.collector(this.product, this.owner).coach(
      packets.map((p) => ({ source: p.source, quality: p.quality, capturedAt: p.observedAt })),
      { target: Object.fromEntries(packets.map((p) => [p.source, p.quality > 0.5 ? 1 : 0])) },
    );
  }

  survivors(capBytes: number) {
    const packets = this.list();
    return this.monitor.collector(this.product, this.owner).selectSurvivors(packets, { target: Object.fromEntries(packets.map((p) => [p.source, 1])) }, capBytes);
  }

  drops_(): ReturnType<DropLog["list"]> {
    return this.drops.list(this.owner);
  }

  plan(): Plan {
    return this.monitor.collector(this.product, this.owner).plan();
  }

  upgrade(plan: Plan): void {
    this.monitor.collector(this.product, this.owner).setPlan(plan);
  }

  budget() {
    return this.monitor.collector(this.product, this.owner).usage();
  }

  // ── delivery ───────────────────────────────────────────────────────────────────────────────

  /** Called by the service `start`, before anything may be captured. */
  private begin(): void {
    this.started = true;
  }

  /** Mint a collector credential for the guard, and start the agent watcher over it. */
  guard_for(): { key: string; routes: AgentRoute[] } {
    const { key, routes } = this.guard.create();
    this.watcher ??= createAgent({ product: this.product, owner: this.owner, key, flows: () => this.flowsReport() });
    this.monitor.collector(this.product, this.owner).localStore();
    return { key, routes };
  }

  async flush(): Promise<number> {
    return this.monitor.flush();
  }

  queued(): unknown[] {
    return [...this.q];
  }

  // ── close and persistence ─────────────────────────────────────────────────────────────────

  /** Stop the ticker and the socket, persist, and mark the window gone. */
  close(): Promise<void> {
    this.pipeline.stop();
    const socket = this.socket;
    this.socket = undefined;
    if (this.cleaned) return Promise.resolve();
    this.cleaned = true;
    this.save();
    if (!socket) return Promise.resolve();
    return new Promise((resolve) => socket.close(() => resolve()));
  }

  save(): void {
    if (!this.dataDir) return;
    const file = vaultPath(this.dataDir);
    // Prefer an existing state file (another product on the same data directory), then own facts.
    const prior = existsSync(file) ? (loadState(file) ?? undefined) : undefined;
    saveState(file, {
      version: 1,
      consents: this.monitor.consent.export(),
      accounts: this.accounts.export(),
      silo: prior?.silo ?? [],
      outbox: prior?.outbox ?? [],
      product: this.product,
      owner: this.owner,
      plan: this.plan(),
      permitted: [...this.permitted],
    } as never);
  }

  /** Reopen a window from a data directory, or `undefined` when it holds no complete state. */
  static restore(dataDir: string): SurveillanceService | undefined {
    const file = vaultPath(dataDir);
    if (!existsSync(file)) return undefined;
    let state: { product?: string; owner?: string };
    try {
      state = loadState(file) as unknown as { product?: string; owner?: string };
    } catch {
      return undefined;
    }
    if (!state?.product || !state.owner || !PRODUCTS.includes(state.product)) return undefined;
    const service = new SurveillanceService({ owner: state.owner, product: state.product, dataDir });
    const widened = (state as { permitted?: SourceId[] }).permitted;
    if (widened) {
      service.permitted.clear();
      for (const source of widened) if (isSourceId(source)) service.permitted.add(source);
    }
    if (typeof (state as { plan?: Plan }).plan === "string") service.upgrade((state as { plan: Plan }).plan);
    return service;
  }

  // ── the collector API ─────────────────────────────────────────────────────────────────────

  /** Serve the collector API, on loopback unless a host is given. */
  listen(port = 8789, host = "127.0.0.1"): Server {
    const server = createServer((req, res) => void this.route(req, res));
    this.socket = server;
    server.listen(port, host);
    return server;
  }

  /** The configured token, or a key this process minted with `guard_for`. */
  private authorized(req: IncomingMessage): boolean {
    const presented = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!presented) return false;
    if (this.guard.check(presented)) return true;
    return this.token !== undefined && timingSafeEqual(sha256(presented), sha256(this.token));
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };
    try {
      // The request target is the caller's text; parsing it can throw, so it stays inside the try.
      const path = (req.url ?? "/").split("?", 1)[0];
      if (req.method === "GET" && path === "/healthz") return send(200, { ok: true, ...this.stats() });
      if (req.method !== "POST" || !ROUTES.some((r) => r.method === "POST" && r.path === path)) return send(404, { error: "not found" });
      if (!this.authorized(req)) {
        return this.token === undefined
          ? send(503, { error: "the collector API has no token configured" })
          : send(401, { error: "bad collector key" });
      }
      if (path === "/v1/watcher") {
        const { watcher, secret } = mintWatcher(this.dataDir ?? this.props.cwd, this.owner, this.clock());
        return send(200, { ...watcher, secret });
      }
      const body = await jsonBody(req, path === "/v1/push" ? MAX_PUSH_BYTES : MAX_BODY_BYTES);
      if (path === "/v1/consent") {
        const { product, scopes } = body;
        if (product !== undefined && (typeof product !== "string" || !PRODUCTS.includes(product))) throw new RequestError(400, "unknown product");
        if (scopes !== undefined && !(Array.isArray(scopes) && scopes.every((s) => typeof s === "string" && (CONSENT_VERBS.has(s) || isSourceId(s))))) {
          throw new RequestError(400, "scopes must be a list of known scopes");
        }
        return send(200, this.consent(product, scopes as string[] | undefined));
      }
      if (path === "/v1/coin") {
        if (typeof body.id !== "string" || !body.id.trim() || body.id.length > 200) throw new RequestError(400, "id must be a packet id");
        return send(200, accept(body.id, this.clock()));
      }
      return send(200, this.receive(body.packets));
    } catch (err) {
      if (err instanceof RequestError) return send(err.status, { error: err.message });
      console.error("HRVST request failed:", err);
      return send(500, { error: "internal error" });
    }
  }

  /** Keep pushed packets. Each must be well formed and belong to this window's owner. */
  private receive(packets: unknown): { accepted: string[]; rejected: { id: string; detail: string }[] } {
    if (!Array.isArray(packets) || packets.length > MAX_PUSH_PACKETS) {
      throw new RequestError(400, `packets must be a list of at most ${MAX_PUSH_PACKETS}`);
    }
    const accepted: string[] = [];
    const rejected: { id: string; detail: string }[] = [];
    for (const item of packets as unknown[]) {
      const p = (item ?? {}) as Partial<HarvestPacket>;
      const id = typeof p.id === "string" ? p.id : "";
      if (!id || typeof p.observedAt !== "string" || !isSourceId(String(p.source)) || !isRecord(p.payload)) {
        rejected.push({ id, detail: "not a harvest packet" });
      } else if (p.owner !== this.owner) {
        rejected.push({ id, detail: "not this owner's packet" });
      } else {
        try {
          this.monitor.silo.keep(p as HarvestPacket);
          accepted.push(id);
        } catch (err) {
          rejected.push({ id, detail: err instanceof SiloFullError ? err.message : "could not be kept" });
        }
      }
    }
    return { accepted, rejected };
  }
}

const CONSENT_VERBS: ReadonlySet<string> = new Set(["capture", "store", "license", "train", "export"]);
const MAX_BODY_BYTES = 64 * 1024;
const MAX_PUSH_BYTES = 8 * 1024 * 1024;
const MAX_PUSH_PACKETS = 1000;

/** A request the caller got wrong; the message is safe to send back. */
class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "RequestError";
    this.status = status;
  }
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a JSON object body of at most `limit` bytes; an oversized one is drained, not buffered. */
function jsonBody(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
      else chunks.length = 0;
    });
    req.on("end", () => {
      if (size > limit) return reject(new RequestError(413, "request body too large"));
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      } catch {
        return reject(new RequestError(400, "body must be JSON"));
      }
      if (!isRecord(body)) return reject(new RequestError(400, "body must be a JSON object"));
      resolve(body);
    });
    req.on("error", reject);
  });
}

/** Minute of the hour, so a pointer stamp can be planned for a quiet minute. */
function minuteInZone(now: Date, _owner: string): boolean {
  return now.getMinutes() % 5 === 0;
}

function join(a: string, b: string): string {
  return a.endsWith("/") || a.endsWith("\\") ? a + b : `${a}/${b.trimStart()}`;
}

/** The silo secret lives beside the state file; a missing one is generated and written. */
function readSecret(file: string | undefined): Buffer | undefined {
  if (!file) return undefined;
  if (existsSync(file)) {
    const hex = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{128}$/i.test(hex)) return Buffer.from(hex, "hex");
  }
  const secret = randomBytes(64);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, secret.toString("hex"), { mode: 0o600 });
  return secret;
}

/** The product head for a service's product. */
export function serviceHead(service: SurveillanceService) {
  const fn = WIRE[service.product as WiredProduct];
  if (!fn) throw new Error(`No HRVST head for ${service.product}`);
  return fn(service.owner, service.monitor.transport, { consent: { get: (owner, product) => service.monitor.consent.get(owner, product) } });
}
