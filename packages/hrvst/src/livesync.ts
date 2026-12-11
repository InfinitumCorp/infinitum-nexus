/**
 * Live sync. A short-lived credential lets the browser hand vitals over on a plain `localStorage`
 * bridge: the extension mints, the page receives, the service reads.
 */
import { createHash } from "node:crypto";
import type { Props } from "./source-live.ts";

export interface Watcher {
  id: string;
  /** SHA-256 of the secret; the secret itself only lives in the browser. */
  digest: string;
  issuedAt: string;
  expiresAt: string;
  owner: string;
}

export const WATCHER_TTL_MS = 10 * 60_000;

function digest(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function mintWatcher(base: string, owner: string, now: Date): { watcher: Watcher; secret: string } {
  const secret = createHash("sha256").update(`${base}:${owner}:${now.getTime()}:${Math.random()}`).digest("base64url").slice(0, 24);
  const watcher: Watcher = {
    id: `wtc_${digest(`${base}:${secret}`).slice(0, 12)}`,
    digest: digest(secret),
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + WATCHER_TTL_MS).toISOString(),
    owner,
  };
  return { watcher, secret };
}

export function watcherValid(watcher: Watcher | undefined, secret: string, now: Date): boolean {
  if (!watcher) return false;
  if (Date.parse(watcher.expiresAt) <= now.getTime()) return false;
  return digest(secret) === watcher.digest;
}

/** Inbox of vitals arriving from the bridge, capped so a fast page cannot grow the queue forever. */
export class Receiver {
  private readonly queue: Record<string, unknown>[] = [];

  private readonly cap: number;

  constructor(cap = 100) {
    this.cap = cap;
  }

  push(vitals: Record<string, unknown>): void {
    this.queue.push(vitals);
    if (this.queue.length > this.cap) this.queue.splice(0, this.queue.length - this.cap);
  }

  pop(): Record<string, unknown> | undefined {
    return this.queue.shift();
  }

  get size(): number {
    return this.queue.length;
  }
}

interface ReceiverProps extends Props {
  receiver?: Receiver;
}

export function livesyncReceiver(p: PropsLike & { receiver?: Receiver }): Receiver {
  return p.receiver ?? (p.receiver = new Receiver());
}

interface PropsLike {
  props?: Props & { receiver?: Receiver };
}
