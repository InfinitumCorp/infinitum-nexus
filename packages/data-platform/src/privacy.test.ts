// © Infinitum Corporation®. All rights reserved.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PrivacyBudget, dpCountDistinct, laplace } from "./privacy.ts";
import { sign, signedHeaders, verify } from "./signing.ts";

const zero = () => 0;

test("privacy budget refuses over-spend and bad inputs", () => {
  assert.throws(() => new PrivacyBudget(0), /positive/);
  assert.throws(() => new PrivacyBudget(Infinity), /finite/);
  assert.throws(() => new PrivacyBudget(NaN), /positive/);
  const b = new PrivacyBudget(1);
  assert.throws(() => b.charge("d", 0), /positive/);
  assert.throws(() => b.charge("d", Number.NaN), /positive/);
  assert.throws(() => b.charge("d", Number.POSITIVE_INFINITY), /positive and finite/);
  b.charge("d", 0.6);
  assert.ok(Math.abs(b.remaining("d") - 0.4) < 1e-9);
  assert.throws(() => b.charge("d", 0.5), /exhausted/);
  assert.equal(b.remaining("other"), 1);
});

test("dpCountDistinct bounds contributions, counts distinct people and suppresses small groups", () => {
  const rows = [
    ...Array.from({ length: 12 }, (_, i) => ({ p: `a${i}`, g: "big" })),
    { p: "a0", g: "big" }, // duplicate person/group counts once
    { p: "a0", g: "other" }, // beyond k=1, dropped
    { p: "z", g: "small" },
  ];
  const budget = new PrivacyBudget(1);
  const out = dpCountDistinct(rows, { dataset: "d", budget, epsilon: 0.5, person: (r) => r.p, group: (r) => r.g, noise: zero });
  assert.deepEqual([...out], [["big", 12]]);
  assert.equal(budget.remaining("d"), 0.5);
});

test("dpCountDistinct honours explicit groups and the budget", () => {
  const budget = new PrivacyBudget(0.5);
  const rows = Array.from({ length: 10 }, (_, i) => ({ p: `p${i}`, g: i < 5 ? "x" : "hidden" }));
  const out = dpCountDistinct(rows, { dataset: "d", budget, epsilon: 0.5, person: (r) => r.p, group: (r) => r.g, groups: ["x", "y"], threshold: 0, noise: zero });
  assert.deepEqual([...out].sort(), [["x", 5], ["y", 0]]);
  assert.throws(() => dpCountDistinct(rows, { dataset: "d", budget, epsilon: 0.1, person: (r) => r.p, group: (r) => r.g }), /exhausted/);
});

test("dpCountDistinct rejects invalid maxGroupsPerPerson without spending budget", () => {
  const budget = new PrivacyBudget(1);
  for (const k of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => dpCountDistinct([{ p: "a", g: "x" }], { dataset: "d", budget, epsilon: 0.5, person: (r) => r.p, group: (r) => r.g, maxGroupsPerPerson: k }), /positive integer/);
  }
  assert.equal(budget.remaining("d"), 1);
});

test("laplace noise is finite and roughly centred", () => {
  let sum = 0;
  for (let i = 0; i < 2000; i++) {
    const v = laplace(1);
    assert.ok(Number.isFinite(v));
    sum += v;
  }
  assert.ok(Math.abs(sum / 2000) < 0.2);
});

test("signing verifies only the exact request", () => {
  const nonce = "ab".repeat(16);
  const sig = sign("secret", 100, nonce, "{}");
  assert.equal(verify("secret", 100, nonce, "{}", sig), true);
  assert.equal(verify("secret", 101, nonce, "{}", sig), false);
  assert.equal(verify("secret", 100, nonce, "{ }", sig), false);
  assert.equal(verify("other", 100, nonce, "{}", sig), false);
  assert.equal(verify("secret", 100, "short", "{}", sig), false);
  assert.equal(verify("secret", 100, nonce, "{}", sig.toUpperCase()), false);
  assert.equal(verify("secret", 100, nonce, "{}", "zz"), false);
});

test("signedHeaders produce a verifiable signature with a fresh nonce", () => {
  const a = signedHeaders("k", "s", "body", 5_500);
  const b = signedHeaders("k", "s", "body", 5_500);
  assert.equal(a["x-infinitum-timestamp"], "5");
  assert.notEqual(a["x-infinitum-nonce"], b["x-infinitum-nonce"]);
  assert.equal(verify("s", 5, a["x-infinitum-nonce"], "body", a["x-infinitum-signature"]), true);
});

test("dpCountDistinct does not spend budget when a row callback throws", () => {
  const budget = new PrivacyBudget(1);
  assert.throws(() => dpCountDistinct([{ p: "a", g: "x" }], { dataset: "d", budget, epsilon: 0.5, person: () => { throw new Error("boom"); }, group: (r) => r.g }), /boom/);
  assert.equal(budget.remaining("d"), 1);
});

test("dpCountDistinct rejects a NaN threshold without spending budget", () => {
  const budget = new PrivacyBudget(1);
  assert.throws(() => dpCountDistinct([{ p: "a", g: "x" }], { dataset: "d", budget, epsilon: 0.5, threshold: NaN, person: (r) => r.p, group: (r) => r.g }), /threshold/);
  assert.equal(budget.remaining("d"), 1);
});

test("dpCountDistinct: out-of-list groups do not consume a person's contribution slot", () => {
  const rows = [{ p: "a", g: "hidden" }, { p: "a", g: "x" }];
  const out = dpCountDistinct(rows, { dataset: "d", budget: new PrivacyBudget(1), epsilon: 1, person: (r) => r.p, group: (r) => r.g, groups: ["x"], threshold: 0, noise: zero });
  assert.deepEqual([...out], [["x", 1]]);
});

test("dpCountDistinct rejects invalid epsilon without spending budget or invoking noise", () => {
  const budget = new PrivacyBudget(1);
  let noiseCalls = 0;
  for (const epsilon of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => dpCountDistinct([{ p: "a", g: "x" }], { dataset: "d", budget, epsilon, person: (r) => r.p, group: (r) => r.g, noise: () => (noiseCalls++, 0) }),
      /epsilon/,
    );
  }
  assert.equal(noiseCalls, 0);
  assert.equal(budget.remaining("d"), 1);
});

test("dpCountDistinct rejects a non-finite noise draw instead of releasing it", () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => dpCountDistinct([{ p: "a", g: "x" }], { dataset: "d", budget: new PrivacyBudget(1), epsilon: 1, person: (r) => r.p, group: (r) => r.g, threshold: 0, noise: () => bad }),
      /non-finite/,
    );
  }
});

test("dpCountDistinct does not spend budget when the noise function misbehaves", () => {
  const budget = new PrivacyBudget(1);
  assert.throws(
    () => dpCountDistinct([{ p: "a", g: "x" }], { dataset: "d", budget, epsilon: 0.5, person: (r) => r.p, group: (r) => r.g, threshold: 0, noise: () => Number.NaN }),
    /non-finite/,
  );
  assert.equal(budget.remaining("d"), 1);
});

test("laplace rejects negative and non-finite scales", () => {
  for (const s of [-1, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => laplace(s), /scale/);
  assert.equal(Math.abs(laplace(0)), 0);
});

test("privacy budget tolerance cannot be exploited by repeated tiny charges", () => {
  const b = new PrivacyBudget(1);
  b.charge("d", 1);
  let accepted = 0;
  for (let i = 0; i < 1000; i++) {
    try {
      b.charge("d", 1e-12);
      accepted++;
    } catch {
      /* exhausted */
    }
  }
  assert.ok(accepted <= 1, `accepted ${accepted} charges after exhaustion`);
  assert.ok(b.remaining("d") >= 0);
  // Other datasets keep their own full budget.
  b.charge("other", 1);
});

test("dpCountDistinct scales noise by maxGroupsPerPerson / epsilon and draws once per group", () => {
  const scales: number[] = [];
  const out = dpCountDistinct([{ p: "a", g: "x" }], {
    dataset: "d",
    budget: new PrivacyBudget(10),
    epsilon: 0.5,
    maxGroupsPerPerson: 3,
    threshold: 0,
    groups: ["x", "y"],
    person: (r) => r.p,
    group: (r) => r.g,
    noise: (s) => (scales.push(s), 0),
  });
  assert.deepEqual(scales, [6, 6]);
  assert.deepEqual([...out], [["x", 1], ["y", 0]]);
});
