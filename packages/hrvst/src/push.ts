/**
 * Pushing packets to a gateway.
 *
 * A transport is any object with `send`. `HttpTransport` posts batches to the collector API. Failed
 * batches wait in an outbox: a permanent reject (4xx other than throttling) is dropped and recorded,
 * a transient failure is retried with backoff and then parked until the next `send`.
 *
 * The outbox is a store of its own, but it holds freshly captured packets that the gateway still
 * expects as plain JSON, so what it seals is the payload inside each packet (`atrest.ts`, its own
 * 512-bit key per owner); a drained packet is handed to the transport with its payload open again.
 */
import { newSiloSecret, openPayload, ownerKey, sealPayload, shield, unshield } from "./atrest.ts";
import type { HarvestPacket } from "./packet.ts";

export type RejectKind = "rejected" | "unreachable" | "rate_limited";

export interface Reject {
  packetId: string;
  kind: RejectKind;
  detail: string;
}

export interface Transport {
  send(packets: readonly HarvestPacket[]): Promise<{ ok: string[]; rejects: Reject[] }>;
}

export interface BatchTransport {
  send(packets: readonly HarvestPacket[]): Promise<{ ok: string[]; rejects: Reject[] }>;
}

export interface FetchLike {
  (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }): Promise<{ status: number; json(): Promise<unknown> }>;
}

export interface HttpTransportOptions {
  baseUrl: string;
  token: string;
  fetch?: FetchLike;
  /** Attempts per batch including the first. */
  attempts?: number;
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = (status: number) => status === 429 || status >= 500;

export class HttpTransport implements Transport {
  private readonly o: Required<Omit<HttpTransportOptions, "fetch" | "sleep">> & { fetch: FetchLike; sleep: (ms: number) => Promise<void> };

  constructor(options: HttpTransportOptions) {
    if (!/^https?:\/\//.test(options.baseUrl)) throw new Error("baseUrl must be http(s)");
    if (!options.token) throw new Error("the collector API needs a token");
    this.o = {
      attempts: 3,
      backoffMs: 200,
      fetch: (async (url, init) => {
        const r = await fetch(url, init);
        return { status: r.status, json: () => r.json() };
      }) as FetchLike,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      ...options,
    };
  }

  async send(packets: readonly HarvestPacket[]): Promise<{ ok: string[]; rejects: Reject[] }> {
    const url = `${this.o.baseUrl.replace(/\/$/, "")}/v1/push`;
    const body = JSON.stringify({ packets });
    let last = "";
    for (let attempt = 0; attempt < this.o.attempts; attempt++) {
      if (attempt > 0) await this.o.sleep(this.o.backoffMs * 2 ** attempt);
      let status: number;
      let json: unknown;
      try {
        const r = await this.o.fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.o.token}` }, body });
        status = r.status;
        json = await r.json().catch(() => ({}));
      } catch (err) {
        last = String(err);
        continue;
      }
      const j = json as { accepted?: string[]; rejected?: { id: string; detail?: string }[] };
      if (status >= 200 && status < 300) {
        return { ok: j.accepted ?? [], rejects: (j.rejected ?? []).map((r) => ({ packetId: r.id, kind: "rejected" as const, detail: r.detail ?? "rejected" })) };
      }
      if (!RETRYABLE(status)) {
        return { ok: [], rejects: packets.map((p) => ({ packetId: p.id, kind: "rejected" as const, detail: `HTTP ${status}` })) };
      }
      last = `HTTP ${status}`;
      if (status === 429) break;
    }
    return { ok: [], rejects: packets.map((p) => ({ packetId: p.id, kind: "rate_limited" as const, detail: last || "throttled" })) };
  }
}

/** Collects every packet in memory. The default for tests and single-process hosts. */
export class SinkTransport implements Transport {
  readonly packets: HarvestPacket[] = [];

  async send(packets: readonly HarvestPacket[]) {
    this.packets.push(...packets);
    return { ok: packets.map((p) => p.id), rejects: [] };
  }

  count(source?: string): number {
    return source ? this.packets.filter((p) => p.source === source).length : this.packets.length;
  }
}

/** Retrying sender that keeps transient failures in the outbox. */
export class Outbox {
  private readonly queue: HarvestPacket[] = [];

  private readonly transport: Transport;
  private readonly cap: number;
  private readonly secret: Uint8Array;
  private readonly keys = new Map<string, Buffer>();

  constructor(transport: Transport, cap = 5_000, secret: Uint8Array = newSiloSecret()) {
    this.transport = transport;
    this.cap = cap;
    if (!Number.isInteger(cap) || cap < 1) throw new Error("outbox cap must be a positive integer");
    if (secret.length !== 64) throw new Error(`an outbox secret must be 64 bytes (512 bits), got ${secret.length}`);
    this.secret = secret;
  }

  private keyFor(owner: string): Buffer {
    let key = this.keys.get(owner);
    if (!key) {
      key = ownerKey(this.secret, "outbox", owner);
      this.keys.set(owner, key);
    }
    return key;
  }

  get size(): number {
    return this.queue.length;
  }

  /** Queue packets. Each payload is sealed here and open only for {@link drain}. */
  enqueue(packets: readonly HarvestPacket[]): void {
    this.queue.push(...packets.slice(0, Math.max(0, this.cap - this.queue.length)).map((p) => this.seal(p)));
  }

  private seal(packet: HarvestPacket): HarvestPacket {
    return { ...packet, payload: sealPayload({ payload: shield(packet.payload) }, this.keyFor(packet.owner)) as unknown as HarvestPacket["payload"] };
  }

  private open(packet: HarvestPacket): HarvestPacket {
    if (typeof packet.payload !== "string") return packet;
    return { ...packet, payload: unshield(openPayload(packet.payload, this.keyFor(packet.owner)).payload) };
  }

  /** Try to deliver everything queued. Transient failures stay queued for the next drain. */
  async drain(): Promise<Reject[]> {
    const rejects: Reject[] = [];
    const sealed = this.queue.splice(0, this.queue.length);
    if (sealed.length === 0) return rejects;
    const batch = sealed.map((p) => this.open(p));
    const result = await this.transport.send(batch);
    const ok = new Set(result.ok);
    const rejected = new Set<string>();
    for (const r of result.rejects) {
      if (r.kind === "rejected") {
        rejected.add(r.packetId);
        rejects.push(r);
      }
    }
    const again = sealed.filter((p) => !ok.has(p.id) && !rejected.has(p.id));
    this.queue.unshift(...again.slice(0, Math.max(0, this.cap - this.queue.length)));
    return rejects;
  }
}
