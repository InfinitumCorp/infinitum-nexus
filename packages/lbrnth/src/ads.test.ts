import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GOOGLE_TEST_PUBLISHER, INTERSTITIAL_MIN_GAP_MS, LABYRINTH_ADMOB, checkAdMobIds, interstitialDue } from "./ads.ts";

test("Labyrinth AdMob ids are Google's TEST ids until LABYRINTH production ids exist", () => {
  const ids = checkAdMobIds(LABYRINTH_ADMOB);
  assert.equal(ids.test, true);
  assert.equal(LABYRINTH_ADMOB.test, true);
  assert.equal(LABYRINTH_ADMOB.appId, "ca-app-pub-3940256099942544~3347511713");
  assert.equal(LABYRINTH_ADMOB.banner, "ca-app-pub-3940256099942544/6300978111");
  assert.equal(LABYRINTH_ADMOB.interstitial, "ca-app-pub-3940256099942544/1033173712");
  for (const id of Object.values(LABYRINTH_ADMOB)) if (typeof id === "string") assert.ok(id.startsWith(GOOGLE_TEST_PUBLISHER));
});

test("the page sends the same ids as src/ads.ts and never a sister product's publisher", () => {
  const page = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  for (const id of [LABYRINTH_ADMOB.appId, LABYRINTH_ADMOB.banner, LABYRINTH_ADMOB.interstitial]) assert.ok(page.includes(`'${id}'`), id);
  assert.equal(/ca-app-pub-(?!3940256099942544)\d{16}/.test(page), false);
});

test("ids must be well formed and share one publisher", () => {
  assert.throws(() => checkAdMobIds({ ...LABYRINTH_ADMOB, appId: "nope" }));
  assert.throws(() => checkAdMobIds({ ...LABYRINTH_ADMOB, banner: "ca-app-pub-1111111111111111/6300978111" }));
  const prod = checkAdMobIds({ appId: "ca-app-pub-1111111111111111~2222222222", banner: "ca-app-pub-1111111111111111/3333333333", interstitial: "ca-app-pub-1111111111111111/4444444444" });
  assert.equal(prod.test, false);
});

test("interstitials come only every 5th commit and at most once per 10 minutes", () => {
  assert.equal(interstitialDue(0, 0, Date.now()), false);
  assert.equal(interstitialDue(4, 0, INTERSTITIAL_MIN_GAP_MS), false);
  assert.equal(interstitialDue(5, 0, INTERSTITIAL_MIN_GAP_MS), true);
  assert.equal(interstitialDue(10, 1000, 1000 + INTERSTITIAL_MIN_GAP_MS - 1), false);
});
