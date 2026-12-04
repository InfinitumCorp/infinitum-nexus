import { createHash } from "node:crypto";

/**
 * Sliding-window rate limit for Labyrinth command routes (ship checklist, rate limits).
 *
 * - Keys are SHA-512 digests of the caller identity (a bearer token or a client address), so raw tokens and
 *   addresses are never stored in memory as map keys.
 * - Memory is bounded: at most `maxKeys` identities are tracked; the oldest-seen identity is evicted first.
 * - Each isolate keeps its own counters. Cloudflare Workers share nothing across isolates, so the Worker also
 *   relies on the edge rate-limit rule for the hard global cap. This limiter stops single-isolate floods.
 */
export interface RateLimitOptions {
  /** Requests allowed per identity inside one window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Maximum identities tracked at once. */
  maxKeys: number;
  now?: () => number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  /** Seconds until the caller may retry; 0 when allowed. */
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check(identity: string): RateLimitDecision;
}

export function rateLimitKey(identity: string): string {
  if (!identity) throw new RangeError("rate limit identity must not be empty");
  return createHash("sha512").update("lbrnth-rate-v1\0").update(identity).digest("base64url");
}

export function createRateLimiter(options: RateLimitOptions): RateLimiter {
  if (!Number.isInteger(options.limit) || options.limit < 1) throw new RangeError("limit must be a positive integer");
  if (!Number.isInteger(options.windowMs) || options.windowMs < 1) throw new RangeError("windowMs must be a positive integer");
  if (!Number.isInteger(options.maxKeys) || options.maxKeys < 1) throw new RangeError("maxKeys must be a positive integer");
  const now = options.now ?? Date.now;
  // Map keeps insertion order, so the first key is the oldest-seen identity.
  const windows = new Map<string, number[]>();

  return {
    check(identity: string): RateLimitDecision {
      const key = rateLimitKey(identity);
      const at = now();
      const cutoff = at - options.windowMs;
      const hits = (windows.get(key) ?? []).filter((t) => t > cutoff);
      if (hits.length >= options.limit) {
        windows.delete(key);
        windows.set(key, hits);
        const retryAfterMs = hits[0]! + options.windowMs - at;
        return { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
      }
      hits.push(at);
      windows.delete(key);
      windows.set(key, hits);
      while (windows.size > options.maxKeys) {
        const oldest = windows.keys().next().value;
        if (oldest === undefined) break;
        windows.delete(oldest);
      }
      return { allowed: true, remaining: options.limit - hits.length, retryAfterSeconds: 0 };
    },
  };
}

/** Command-route defaults: 120 requests per identity per minute, tracking up to 10 000 identities per isolate. */
export const LABYRINTH_RATE_LIMIT: RateLimitOptions = { limit: 120, windowMs: 60_000, maxKeys: 10_000 };
