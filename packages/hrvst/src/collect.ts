/**
 * The collection result and the live-source ticker.
 *
 * The ticker walks the sources the owner switched on for the product, in order, every
 * `intervalMs`, and captures whichever are due. Each source has a path that already knows how to
 * read it (a file, a history buffer, a clock). A source that throws is dropped, never fatal.
 */
import type { Monitor } from "./monitor.ts";
import type { DropReason } from "./drop.ts";
import type { SourceId } from "./source.ts";

export type Collection =
  | { ok: true; packetId: string; quality?: number; /** False when the silo was full and the packet is not held. */ held?: boolean }
  | { ok: false; reason: DropReason; detail: string };

export interface PipelineSource {
  id: SourceId;
  /** Build a capture or `null` when there is nothing to send this tick. */
  read(): Record<string, unknown> | null | Promise<Record<string, unknown> | null>;
  enabled?: boolean;
}

export interface PipelineOptions {
  intervalMs?: number;
  sources: readonly PipelineSource[];
}

export const DEFAULT_TICK_MS = 15_000;

export class Pipeline {
  private readonly intervalMs: number;
  private readonly sources: readonly PipelineSource[];
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(options: PipelineOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_TICK_MS;
    if (this.intervalMs < 250) throw new Error("intervalMs must be at least 250");
    this.sources = options.sources;
  }

  get sources_(): readonly PipelineSource[] {
    return this.sources;
  }

  /** One pass. Returns a result per source, including for sources that produced nothing. */
  async tick(monitor: Monitor, product: string, owner: string): Promise<{ source: SourceId; result: Collection | null }[]> {
    const out: { source: SourceId; result: Collection | null }[] = [];
    for (const source of this.sources) {
      if (source.enabled === false) continue;
      let payload: Record<string, unknown> | null;
      try {
        payload = await source.read();
      } catch (err) {
        out.push({ source: source.id, result: { ok: false, reason: "invalid", detail: err instanceof Error ? err.message : String(err) } });
        continue;
      }
      if (!payload) {
        out.push({ source: source.id, result: null });
        continue;
      }
      const r = await monitor.capture(product, owner, { source: source.id, ...payload });
      out.push({ source: source.id, result: r.ok ? { ok: true, packetId: r.packet.id, quality: r.packet.quality } : { ok: false, reason: r.reason, detail: r.detail } });
    }
    return out;
  }

  start(monitor: Monitor, product: string, owner: string): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      void this.tick(monitor, product, owner).finally(() => (this.running = false));
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  get started(): boolean {
    return this.timer !== undefined;
  }
}

/** A password generator whose alphabet has no look-alikes (iwannadictionary, but on purpose). */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

export function password(length = 20): string {
  if (!Number.isInteger(length) || length < 8) throw new Error("password length must be at least 8");
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}
