// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { sign, verify, signedHeaders, SIGNATURE_VERSION } from "./signing.ts";
import { PrivacyBudget, dpCountDistinct, laplace } from "./privacy.ts";

const S = "test-only-secret-0123456789abcdef0123";
const N = "a".repeat(32);

test("sign is deterministic hex HMAC and verify accepts it", () => {
  const sig = sign(S, 1000, N, "{}");
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(sig, sign(S, 1000, N, "{}"));
  assert.equal(SIGNATURE_VERSION, "v1");
  assert.equal(verify(S, 1000, N, "{}", sig), true);
});

test("verify rejects tampering of body, timestamp, nonce, secret", () => {
  const sig = sign(S, 1000, N, "{}");
  assert.equal(verify(S, 1000, N, "{ }", sig), false);
  assert.equal(verify(S, 1001, N, "{}", sig), false);
  assert.equal(verify(S, 1000, "b".repeat(32), "{}", sig), false);
  assert.equal(verify("other-secret", 1000, N, "{}", sig), false);
});

test("verify rejects malformed signature and nonce without throwing", () => {
  const sig = sign(S, 1000, N, "{}");
  assert.equal(verify(S, 1000, N, "{}", "zz"), false);
  assert.equal(verify(S, 1000, N, "{}", sig.toUpperCase()), false);
  assert.equal(verify(S, 1000, "short", "{}", sig), false);
  assert.equal(verify(S, 1000, "g".repeat(32), "{}", sig), false);
  assert.equal(verify(S, 1000, "a".repeat(65), "{}", sig), false);
});

test("signedHeaders builds verifiable headers with fresh nonces", () => {
  const h1 = signedHeaders("key_cloud", S, "body", 5_500);
  const h2 = signedHeaders("key_cloud", S, "body", 5_500);
  assert.equal(h1["x-infinitum-key"], "key_cloud");
  assert.equal(h1["x-infinitum-timestamp"], "5");
  assert.notEqual(h1["x-infinitum-nonce"], h2["x-infinitum-nonce"]);
  assert.equal(verify(S, 5, h1["x-infinitum-nonce"]!, "body", h1["x-infinitum-signature"]!), true);
});

test("laplace noise is finite, roughly zero-mean and scales", () => {
  let sum = 0;
  let abs = 0;
  const n = 4000;
  for (let i = 0; i < n; i++) {
    const v = laplace(2);
    assert.ok(Number.isFinite(v));
    sum += v;
    abs += Math.abs(v);
  }
  assert.ok(Math.abs(sum / n) < 0.3);
  assert.ok(abs / n > 1.5 && abs / n < 2.5); // E|X| = scale
});

test("PrivacyBudget tracks per dataset and refuses overspend", () => {
  const b = new PrivacyBudget(1);
  assert.throws(() => new PrivacyBudget(0));
  b.charge("a", 0.4);
  b.charge("a", 0.6);
  assert.throws(() => b.charge("a", 0.01), /exhausted for a/);
  assert.equal(b.remaining("b"), 1);
  assert.throws(() => b.charge("b", 0), /positive/);
  assert.throws(() => b.charge("b", -1), /positive/);
});

test("dpCountDistinct bounds contributions, suppresses small groups, charges budget", () => {
  const rows: { p: string; g: string }[] = [];
  for (let i = 0; i < 20; i++) rows.push({ p: `u${i}`, g: "big" });
  rows.push({ p: "u0", g: "other" }); // u0 already used its single group
  rows.push({ p: "solo", g: "tiny" });
  const budget = new PrivacyBudget(1);
  const out = dpCountDistinct(rows, {
    dataset: "d", budget, epsilon: 0.5, person: (r) => r.p, group: (r) => r.g, noise: () => 0,
  });
  assert.equal(out.get("big"), 20);
  assert.equal(out.has("tiny"), false);
  assert.equal(out.has("other"), false);
  assert.equal(budget.remaining("d"), 0.5);
});

test("dpCountDistinct honours maxGroupsPerPerson, explicit groups and noise scale", () => {
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push({ p: `u${i}`, g: "a" }, { p: `u${i}`, g: "b" }, { p: `u${i}`, g: "c" });
  const scales: number[] = [];
  const out = dpCountDistinct(rows, {
    dataset: "d", budget: new PrivacyBudget(5), epsilon: 2, maxGroupsPerPerson: 2,
    person: (r) => r.p, group: (r) => r.g, groups: ["a", "b", "z"], threshold: 1,
    noise: (s) => (scales.push(s), 0),
  });
  assert.deepEqual([...out.entries()].sort(), [["a", 12], ["b", 12]]);
  assert.deepEqual(scales, [1, 1, 1]); // k/epsilon = 2/2, one per listed group
});

test("dpCountDistinct refuses when budget is spent before reading rows", () => {
  const budget = new PrivacyBudget(0.1);
  assert.throws(
    () => dpCountDistinct([], { dataset: "d", budget, epsilon: 0.5, person: () => "", group: () => "" }),
    /exhausted/,
  );
});
