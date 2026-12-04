import { test } from "node:test";
import assert from "node:assert/strict";
import { signWebhook, verifyWebhook, WEBHOOK_DEFAULT_TOLERANCE_MS } from "./webhooks.ts";

// 64 random-looking bytes in fixtures are synthetic; never a real client secret.
const orgA = "0123456789abcdef0123456789abcdef-orgA";
const orgB = "fedcba9876543210fedcba9876543210-orgB";
const body = JSON.stringify({ event: "push", repo: "veil", ref: "refs/heads/main" });
const now = 1_765_000_000_000;

test("a delivery signed with the org secret verifies within tolerance", () => {
  const header = signWebhook(orgA, body, now);
  assert.match(header, /^t=\d+,v1=[0-9a-f]{128}$/);
  assert.deepEqual(verifyWebhook(orgA, body, header, now + 1000), { ok: true });
});

test("tampering with the body fails the signature", () => {
  const header = signWebhook(orgA, body, now);
  const tampered = body.replace("main", "mainx");
  assert.deepEqual(verifyWebhook(orgA, tampered, header, now), { ok: false, reason: "signature-mismatch" });
});

test("one flipped hex digit in the signature fails", () => {
  const header = signWebhook(orgA, body, now);
  const last = header.slice(-1) === "0" ? "1" : "0";
  const forged = header.slice(0, -1) + last;
  assert.deepEqual(verifyWebhook(orgA, body, forged, now), { ok: false, reason: "signature-mismatch" });
});

test("another tenant's secret cannot verify this org's deliveries", () => {
  const header = signWebhook(orgA, body, now);
  assert.deepEqual(verifyWebhook(orgB, body, header, now), { ok: false, reason: "signature-mismatch" });
});

test("stale and future timestamps are rejected outside the tolerance window", () => {
  const old = signWebhook(orgA, body, now - WEBHOOK_DEFAULT_TOLERANCE_MS - 1);
  assert.deepEqual(verifyWebhook(orgA, body, old, now), { ok: false, reason: "stale-timestamp" });
  const future = signWebhook(orgA, body, now + WEBHOOK_DEFAULT_TOLERANCE_MS + 1);
  assert.deepEqual(verifyWebhook(orgA, body, future, now), { ok: false, reason: "future-timestamp" });
});

test("malformed headers are rejected without throwing", () => {
  for (const header of ["", "t=1", "v1=abc", `t=${now},v1=zz`, `t=${now},v1=${"a".repeat(127)}`]) {
    assert.deepEqual(verifyWebhook(orgA, body, header, now), { ok: false, reason: "malformed-header" });
  }
});

test("secrets shorter than 32 bytes are refused for signing and verifying", () => {
  assert.throws(() => signWebhook("short", body, now), RangeError);
  const header = signWebhook(orgA, body, now);
  assert.throws(() => verifyWebhook("short", body, header, now), RangeError);
});

test("raw byte bodies sign the same as their UTF-8 text", () => {
  const bytes = new TextEncoder().encode(body);
  assert.equal(signWebhook(orgA, bytes, now), signWebhook(orgA, body, now));
});
