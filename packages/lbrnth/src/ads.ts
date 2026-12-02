/**
 * Google AdMob for Labyrinth *LBRNTH on mobile (Android and iOS) hosts.
 *
 * No LABYRINTH AdMob app ID or ad unit exists in this repository, so every value below is one
 * of Google's public TEST identifiers. TEST ids never pay out. Replace them with LABYRINTH's own
 * production ids from the AdMob console (publisher account owned by Infinitum) before a release;
 * do not reuse another product's units (Cumulus Mail, VEIL and the VEIL browser have their own).
 *
 * Labyrinth has no native app of its own: on phones its workspace page runs inside an Infinitum
 * host app. The page asks the host for an ad through the Infinitum ads bridge described in
 * docs/LBRNTH-BUILD.md (Mobile ads); a plain browser has no bridge, so nothing is requested there
 * and the page never draws an ad slot of its own.
 */
export const LABYRINTH_ADMOB = Object.freeze({
  /** TEST: Google's sample AdMob app id. */
  appId: "ca-app-pub-3940256099942544~3347511713",
  /** TEST: Google's sample banner unit. */
  banner: "ca-app-pub-3940256099942544/6300978111",
  /** TEST: Google's sample interstitial unit. */
  interstitial: "ca-app-pub-3940256099942544/1033173712",
  /** True while any id above is a Google TEST id. */
  test: true,
});

/** Google's sample publisher. Every id under it is a test id. */
export const GOOGLE_TEST_PUBLISHER = "ca-app-pub-3940256099942544";

/** An interstitial is offered at most after every this many commits... */
export const INTERSTITIAL_EVERY_COMMITS = 5;
/** ...and never more often than this. */
export const INTERSTITIAL_MIN_GAP_MS = 10 * 60 * 1000;

const APP_ID = /^ca-app-pub-\d{16}~\d{10}$/;
const UNIT_ID = /^ca-app-pub-\d{16}\/\d{10}$/;

export interface AdMobIds { appId: string; banner: string; interstitial: string }

/** Throws unless the ids are well formed and all belong to one AdMob publisher. */
export function checkAdMobIds(ids: AdMobIds): AdMobIds & { test: boolean } {
  if (!APP_ID.test(ids.appId)) throw new Error("AdMob app id must look like ca-app-pub-<16 digits>~<10 digits>");
  for (const unit of [ids.banner, ids.interstitial]) if (!UNIT_ID.test(unit)) throw new Error("AdMob unit id must look like ca-app-pub-<16 digits>/<10 digits>");
  const publisher = ids.appId.split("~")[0];
  if (![ids.banner, ids.interstitial].every(unit => unit.split("/")[0] === publisher)) throw new Error("AdMob units must belong to the app id's publisher");
  return { ...ids, test: publisher === GOOGLE_TEST_PUBLISHER };
}

/**
 * Whether an interstitial may be offered after a commit: every INTERSTITIAL_EVERY_COMMITS commits
 * and at least INTERSTITIAL_MIN_GAP_MS after the previous one. Never mid-edit: callers ask only
 * after a commit has been saved.
 */
export function interstitialDue(commits: number, lastShownAt: number, now: number): boolean {
  return commits > 0 && commits % INTERSTITIAL_EVERY_COMMITS === 0 && now - lastShownAt >= INTERSTITIAL_MIN_GAP_MS;
}
