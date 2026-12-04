# Labyrinth *LBRNTH: store launch checklist for host apps

Labyrinth ships as a web page inside Infinitum host apps. These items belong to the host app target; the page side is done.

## Ads bridge: consent first
1. On load the page posts `{ type: "consent-request" }` over the bridge (Android `InfinitumAds.postMessage`, iOS `infinitumAds`).
2. The host runs Google UMP (`requestConsentInfoUpdate`, `loadAndShowConsentFormIfRequired`). On iOS it also asks App Tracking
   Transparency before any personalized ad; without permission it reports `nonPersonalized: true`.
3. The host calls `window.infinitumAdsConsent({ canRequestAds, nonPersonalized, privacyOptionsRequired })`.
4. Only then the page sends `banner` / `interstitial` (each carries `nonPersonalized`). `canRequestAds: false` hides the banner.
5. `privacyOptionsRequired: true` shows "Ad privacy choices"; it posts `{ type: "privacy-options" }` and the host shows the UMP options form.
Ad ids stay Google TEST ids until William supplies production ids.

## iOS `PrivacyInfo.xcprivacy` (host target)
Declare: Cumulus ID account (User ID, app functionality, not linked to tracking), user content (app functionality), usage data to
HRVST only if enabled, AdMob advertising data and device ID (third-party advertising). `NSPrivacyTracking` is true only if
personalized ads are allowed after ATT; list the AdMob tracking domains then. Required-reason APIs: UserDefaults CA92.1;
file timestamp C617.1; system boot time 35F9.1; disk space E174.1 only where the host uses them. Info.plist needs
`NSUserTrackingUsageDescription` and `GADApplicationIdentifier` (TEST app id until production).

## Android (host target)
targetSdk 35 or higher, `bundleRelease`, declare only used permissions (INTERNET, and AD_ID only with ads), back up no secrets,
fill the Play data safety form from `docs/play-data-safety.md`, account deletion URL = `https://<host>/account/delete`.

## Sign-in and deletion
Cumulus ID only. Google and Apple are inside Cumulus ID (`provider=google|apple` hint on authorize; the page names only providers
`/api/auth/providers` returns). Delete account: Account & privacy panel, then `/account/delete`.

## Credentials only William can supply
Apple Developer Team ID, Services ID and key; Play Console upload key; AdMob production app and unit ids; HRVST host.
