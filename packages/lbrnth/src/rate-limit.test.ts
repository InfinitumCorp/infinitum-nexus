import { test } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, rateLimitKey } from "./rate-limit.ts";

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

test("allows up to the limit, then refuses with a Retry-After", () => {
  const c = clock();
  const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, maxKeys: 100, now: c.now });
  assert.deepEqual(limiter.check("token-a"), { allowed: true, remaining: 2, retryAfterSeconds: 0 });
  assert.equal(limiter.check("token-a").allowed, true);
  assert.equal(limiter.check("token-a").allowed, true);
  const refused = limiter.check("token-a");
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0);
  assert.equal(refused.retryAfterSeconds, 60);
});

test("the window slides: old hits expire and the caller is allowed again", () => {
  const c = clock();
  const limiter = createRateLimiter({ limit: 2, windowMs: 10_000, maxKeys: 100, now: c.now });
  limiter.check("a");
  c.advance(4_000);
  limiter.check("a");
  assert.equal(limiter.check("a").allowed, false);
  c.advance(6_001); // first hit is now 10 001 ms old
  assert.equal(limiter.check("a").allowed, true);
});

test("Retry-After counts down from the oldest hit in the window", () => {
  const c = clock();
  const limiter = createRateLimiter({ limit: 1, windowMs: 30_000, maxKeys: 10, now: c.now });
  limiter.check("a");
  c.advance(10_000);
  assert.equal(limiter.check("a").retryAfterSeconds, 20);
});

test("identities are independent: one caller cannot exhaust another", () => {
  const c = clock();
  const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 10, now: c.now });
  assert.equal(limiter.check("tenant-one").allowed, true);
  assert.equal(limiter.check("tenant-one").allowed, false);
  assert.equal(limiter.check("tenant-two").allowed, true);
});

test("memory is bounded: the oldest identity is evicted and its counter resets", () => {
  const c = clock();
  const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 2, now: c.now });
  limiter.check("first");
  limiter.check("second");
  limiter.check("third"); // evicts "first"
  assert.equal(limiter.check("first").allowed, true, "evicted identity starts a fresh window");
  assert.equal(limiter.check("third").allowed, false, "recent identity keeps its window");
});

test("keys are hashed, not the raw identity, and are stable", () => {
  const key = rateLimitKey("Bearer-secret-token-value");
  assert.equal(key.includes("secret"), false);
  assert.equal(key, rateLimitKey("Bearer-secret-token-value"));
  assert.notEqual(key, rateLimitKey("Bearer-secret-token-valu"));
});

test("rejects invalid configuration and empty identities", () => {
  assert.throws(() => createRateLimiter({ limit: 0, windowMs: 1, maxKeys: 1 }), RangeError);
  assert.throws(() => createRateLimiter({ limit: 1, windowMs: 0, maxKeys: 1 }), RangeError);
  assert.throws(() => createRateLimiter({ limit: 1, windowMs: 1, maxKeys: 0 }), RangeError);
  assert.throws(() => createRateLimiter({ limit: 1.5, windowMs: 1, maxKeys: 1 }), RangeError);
  assert.throws(() => rateLimitKey(""), RangeError);
});
