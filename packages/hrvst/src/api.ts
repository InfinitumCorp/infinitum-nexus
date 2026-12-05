/**
 * The product side of HRVST: what an app window calls.
 *
 * The window opens with one line, reports its own facts and closes. Everything it hears back is a
 * receipt: a code when a packet landed, a reason in words when it did not. A window never talks to
 * the gateway, never sees a key it did not mint, and cannot reach another owner.
 */
import type { BrowserVitals } from "./telemetry.ts";
import type { Fix } from "./location.ts";
import type { SensorKind } from "./sensor.ts";
import { SOURCE_IDS, type SourceId } from "./source.ts";
import { ExpiredError, SurveillanceService, serviceHead, type Desk, type Stats } from "./service.ts";
import { CoinBook, accept, dropCab, type Coin } from "./coin.ts";
import type { Agent } from "./agent.ts";
import type { Collector } from "./hub.ts";

export interface OpenOptions {
  owner: string;
  product: string;
  dataDir?: string;
  service?: SurveillanceService;
  clock?: () => Date;
  tickMs?: number;
}

/** Windows kept per process, so a reopened window finds its service again. */
const SERVICES = new Map<string, SurveillanceService>();
const COINS = new CoinBook();

const key = (owner: string, product: string) => `${product}|${owner}`;

export function open(o: OpenOptions): Agent {
  const existing = SERVICES.get(key(o.owner, o.product));
  const service = existing ?? new SurveillanceService({
    owner: o.owner,
    product: o.product,
    dataDir: o.dataDir,
    monitor: o.service?.monitor,
    clock: o.clock,
    tickMs: o.tickMs,
  });
  SERVICES.set(key(o.owner, o.product), service);
  if (!existing) service.consent();
  const { key: collectorKey, routes } = service.guard_for();
  service.watch(o.dataDir ? join(o.dataDir, "vitals.json") : undefined);
  return { role: "agent", product: o.product, owner: o.owner, key: collectorKey, routes, flows: () => service.flowsReport(), ...(o.dataDir ? { file: join(o.dataDir, "vitals.json") } : {}) };
}

function join(a: string, b: string): string {
  return a.endsWith("/") || a.endsWith("\\") ? a + b : `${a}/${b}`;
}

export async function close(o: OpenOptions): Promise<boolean> {
  const service = SERVICES.get(key(o.owner, o.product));
  if (!service) return false;
  SERVICES.delete(key(o.owner, o.product));
  await service.close();
  return true;
}

export function isLive(o: OpenOptions): boolean {
  const service = SERVICES.get(key(o.owner, o.product));
  return service !== undefined && service.isStarted();
}

export function get(o: OpenOptions): SurveillanceService {
  const service = SERVICES.get(key(o.owner, o.product));
  if (!service) throw new Error(`${o.product} has no open window for this owner`);
  return service;
}

export function stats(o: OpenOptions): Stats {
  const service = SERVICES.get(key(o.owner, o.product));
  return service ? service.stats() : { lab: "A", product: o.product, owners: 0, sources: 0, started: false, paused: 0, pending: 0 };
}

export function desk(o: OpenOptions): Desk {
  const service = SERVICES.get(key(o.owner, o.product));
  return service ? service.desk() : { product: o.product, owners: o.owner, windows: "" };
}

export function collector(o: OpenOptions): Collector {
  return serviceHead(get(o));
}

export function service(o: OpenOptions): SurveillanceService {
  return get(o);
}

/** One capture, with a receipt either way. */
async function capture(o: OpenOptions, source: SourceId, run: (svc: SurveillanceService) => Promise<import("./collect.ts").Collection>): Promise<Coin> {
  // Receipts are stamped by the window's clock when it has one, so two captures at the same clock
  // reading produce the same `at` (a fixed clock in a test, for instance).
  const at = () => (o.clock ? o.clock() : new Date());
  try {
    const r = await run(get(o));
    const c = r.ok ? accept(r.packetId, at()) : dropCab(r.reason, at(), r.detail);
    return COINS.add(o.owner, c);
  } catch (err) {
    if (err instanceof ExpiredError) return COINS.add(o.owner, dropCab("not_connected", at(), err.product));
    throw err;
  }
}

export function vitals(o: OpenOptions, v: BrowserVitals): Promise<Coin> {
  return capture(o, "browser_vitals", (s) => s.vitals(v));
}

export function fix(o: OpenOptions, f: Fix): Promise<Coin> {
  return capture(o, "location", (s) => s.fix(f));
}

export function sensor(o: OpenOptions, kind: SensorKind, value: number): Promise<Coin> {
  return capture(o, "sensor", (s) => s.sensor(kind, value));
}

export function activity(o: OpenOptions, feature: string, action: string): Promise<Coin> {
  return capture(o, "app_activity", (s) => s.activity(feature, action));
}

export function mail(o: OpenOptions, direction: string, senderDomain: string, recipientCount: number, sizeBytes: number): Promise<Coin> {
  return capture(o, "mail_metadata", (s) => s.mail(direction, senderDomain, recipientCount, sizeBytes));
}

export function coins(o: OpenOptions): Coin[] {
  return COINS.list(o.owner);
}

/** Flip the consent of one source without closing the window. */
export function flip(o: OpenOptions, source: SourceId, on: boolean): void {
  if (!SOURCE_IDS.includes(source)) throw new Error(`Unknown source: ${source}`);
  const service = get(o);
  if (on) service.resume(source);
  else service.pause(source);
}

/** Switch every source off, or back on. */
export function pauseAll(o: OpenOptions): void {
  get(o).pause();
}

export function resumeAll(o: OpenOptions): void {
  get(o).resume();
}
