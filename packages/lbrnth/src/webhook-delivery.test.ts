import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyWebhook } from "./webhooks.ts";
import {
  assertWebhookUrl, attemptWebhookDelivery, buildWebhookDelivery, isRetryableStatus, nextRetryDelayMs,
  WebhookPolicyError, WEBHOOK_MAX_ATTEMPTS, WEBHOOK_MAX_PAYLOAD_BYTES,
} from "./webhook-delivery.ts";

// Synthetic secrets, never real client material.
const orgA = "0123456789abcdef0123456789abcdef-orgA";
const orgB = "fedcba9876543210fedcba9876543210-orgB";
const now = 1_765_000_000_000;

test("accepts public HTTPS endpoints", () => {
  assert.equal(assertWebhookUrl("https://hooks.example.com/labyrinth").hostname, "hooks.example.com");
  assert.equal(assertWebhookUrl("https://8.8.8.8/x").hostname, "8.8.8.8");
});

test("refuses plain HTTP, credentials, fragments, odd ports and oversized URLs", () => {
  for (const bad of [
    "http://hooks.example.com/x", "https://user:pw@hooks.example.com/x", "https://hooks.example.com/x#frag",
    "https://hooks.example.com:8443/x", "not a url", "", `https://hooks.example.com/${"a".repeat(2100)}`,
  ]) assert.throws(() => assertWebhookUrl(bad), WebhookPolicyError, bad);
});

test("refuses loopback, private, link-local and metadata addresses (SSRF guard)", () => {
  for (const host of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "224.0.0.1", "[::1]", "[fd00::1]", "999.1.1.1",
  ]) assert.throws(() => assertWebhookUrl(`https://${host}/x`), WebhookPolicyError, host);
  for (const name of ["localhost", "router.local", "svc.internal", "intranet"]) {
    assert.throws(() => assertWebhookUrl(`https://${name}/x`), WebhookPolicyError, name);
  }
  assert.doesNotThrow(() => assertWebhookUrl("https://172.32.0.1/x"));
});

test("a delivery is signed with the target organization's secret and names its event", () => {
  const d = buildWebhookDelivery({ event: "push", payload: { ref: "refs/heads/main" }, secret: orgA, timestampMs: now, deliveryId: "d-1" });
  assert.equal(d.headers["Labyrinth-Event"], "push");
  assert.equal(d.headers["Labyrinth-Delivery"], "d-1");
  assert.equal(verifyWebhook(orgA, d.body, d.headers["Labyrinth-Signature"] as string, now).ok, true);
  // Another tenant's secret cannot verify this delivery.
  assert.equal(verifyWebhook(orgB, d.body, d.headers["Labyrinth-Signature"] as string, now).ok, false);
});

test("tampered bodies fail verification and oversized or invalid events are refused", () => {
  const d = buildWebhookDelivery({ event: "push", payload: { n: 1 }, secret: orgA, timestampMs: now });
  assert.equal(verifyWebhook(orgA, d.body.replace('"n":1', '"n":2'), d.headers["Labyrinth-Signature"] as string, now).ok, false);
  assert.throws(() => buildWebhookDelivery({ event: "Push Event", payload: {}, secret: orgA, timestampMs: now }), WebhookPolicyError);
  assert.throws(() => buildWebhookDelivery({ event: "push", payload: "x".repeat(WEBHOOK_MAX_PAYLOAD_BYTES), secret: orgA, timestampMs: now }), WebhookPolicyError);
});

test("only transient statuses are retried; redirects and other 4xx are final", () => {
  for (const s of [408, 429, 500, 503, 599]) assert.equal(isRetryableStatus(s), true, String(s));
  assert.equal(isRetryableStatus(null), true);
  for (const s of [301, 302, 400, 401, 403, 404, 410]) assert.equal(isRetryableStatus(s), false, String(s));
});

test("retry backoff is finite and grows", () => {
  const delays: number[] = [];
  for (let attempt = 1; attempt < WEBHOOK_MAX_ATTEMPTS; attempt++) delays.push(nextRetryDelayMs(attempt) as number);
  assert.deepEqual(delays, [...delays].sort((a, b) => a - b));
  assert.equal(nextRetryDelayMs(WEBHOOK_MAX_ATTEMPTS), null);
  assert.throws(() => nextRetryDelayMs(0), RangeError);
});

test("an attempt posts with redirects refused, cancels the body, and classifies the outcome", async () => {
  const d = buildWebhookDelivery({ event: "push", payload: {}, secret: orgA, timestampMs: now });
  const url = assertWebhookUrl("https://hooks.example.com/x");
  const seen: RequestInit[] = [];
  let cancelled = false;
  const ok = await attemptWebhookDelivery(url, d, async (_u, init) => {
    seen.push(init as RequestInit);
    return { status: 204, body: { cancel: async () => { cancelled = true; } } } as unknown as Response;
  });
  assert.deepEqual(ok, { ok: true, status: 204 });
  assert.equal(seen[0]?.redirect, "error");
  assert.equal(seen[0]?.method, "POST");
  assert.equal(cancelled, true);

  const redirect = await attemptWebhookDelivery(url, d, async () => ({ status: 302, body: null } as unknown as Response));
  assert.deepEqual(redirect, { ok: false, status: 302, retryable: false });
  const down = await attemptWebhookDelivery(url, d, async () => { throw new TypeError("network"); });
  assert.deepEqual(down, { ok: false, status: null, retryable: true });
});
