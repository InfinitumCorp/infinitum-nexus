// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PrivacyBudget, dpCountDistinct, laplace } from "./privacy.ts";

const rows = Array.from({ length: 30 }, (_, i) => ({ p: `p${i}`, g: "a" }));
const base = (budget: PrivacyBudget) => ({
  dataset: "d", budget, epsilon: 1, person: (r: { p: string }) => r.p, group: (r: { g: string }) => r.g, noise: () => 0,
});

test("privacy: budget rejects non-finite and non-positive values", () => {
  assert.throws(() => new PrivacyBudget(0));
  assert.throws(() => new PrivacyBudget(Infinity));
  assert.throws(() => new PrivacyBudget(NaN));
  const b = new PrivacyBudget(2);
  assert.throws(() => b.charge("d", NaN));
  assert.throws(() => b.charge("d", Infinity));
  assert.throws(() => b.charge("d", -1));
  assert.equal(b.remaining("d"), 2);
});

test("privacy: budget is tracked per dataset and exhausts", () => {
  const b = new PrivacyBudget(1);
  b.charge("x", 0.6);
  assert.ok(Math.abs(b.remaining("x") - 0.4) < 1e-9);
  assert.equal(b.remaining("y"), 1);
  assert.throws(() => b.charge("x", 0.5), /exhausted/);
});

test("privacy: invalid maxGroupsPerPerson does not burn budget", () => {
  const b = new PrivacyBudget(5);
  for (const k of [0, -1, 1.5, NaN]) {
    assert.throws(() => dpCountDistinct(rows, { ...base(b), maxGroupsPerPerson: k }), /maxGroupsPerPerson/);
  }
  assert.equal(b.remaining("d"), 5);
});

test("privacy: invalid epsilon does not burn budget", () => {
  const b = new PrivacyBudget(5);
  assert.throws(() => dpCountDistinct(rows, { ...base(b), epsilon: NaN }), /epsilon/);
  assert.equal(b.remaining("d"), 5);
});

test("privacy: contribution bounding, suppression and explicit groups", () => {
  const b = new PrivacyBudget(10);
  const multi = [...rows, ...rows.map((r) => ({ p: r.p, g: "b" }))];
  const out = dpCountDistinct(multi, base(b));
  assert.equal(out.get("a"), 30);
  assert.equal(out.has("b"), false); // k=1: only first group counted per person
  const out2 = dpCountDistinct(multi, { ...base(b), maxGroupsPerPerson: 2, groups: ["a", "b", "c"] });
  assert.equal(out2.get("b"), 30);
  assert.equal(out2.has("c"), false); // 0 < threshold
  const out3 = dpCountDistinct(rows, { ...base(b), threshold: 31 });
  assert.equal(out3.size, 0);
});

test("privacy: laplace is finite and roughly symmetric", () => {
  let pos = 0;
  for (let i = 0; i < 2000; i++) {
    const v = laplace(1);
    assert.ok(Number.isFinite(v));
    if (v > 0) pos++;
  }
  assert.ok(pos > 800 && pos < 1200);
});
