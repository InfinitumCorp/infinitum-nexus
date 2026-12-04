# Labyrinth *LBRNTH: Google Play data safety (draft that matches the code)

Labyrinth's `/labyrinth` workspace page runs inside an Infinitum host app: `apps/lbrnth-android` (WebView with the
ads bridge; applicationId and store listing are not yet set by William). This table is what the host's Play listing
declares for the Labyrinth page. Update it in the same change as any code that collects something new.

| Data type | Collected | Shared | Purpose | Required | Encrypted in transit | Deletable |
|---|---|---|---|---|---|---|
| User IDs (Cumulus ID `cid`, organization id) | Yes | No | App functionality, account management | Yes | Yes (HTTPS) | Yes, in-app Delete account |
| Email address (from Cumulus ID, never read by the page) | No by the page | No | n/a | n/a | n/a | n/a |
| User content: files, commit messages, repository names the person saves | Yes | No | App functionality | Yes | Yes | Yes, with the account |
| App interactions (action names, product, ok, status) to HRVST | Only when `HRVST_USAGE_ENDPOINT` is set; off by default | No | Analytics | No | Yes | Yes (HRVST erase) |
| Device or other IDs for ads (AdMob) | Only in a host app with the ads bridge, after UMP consent | Yes, with Google AdMob | Advertising | No | Yes | Via device ad settings |
| Location, contacts, photos, files outside the app, financial or health data | No | No | n/a | n/a | n/a | n/a |

Notes that match the code:
- The page never sends repository names, paths, messages or content to HRVST (`src/page-hooks.test.ts`).
- Ads: the page asks the host for consent first (`consent-request`) and requests no banner or interstitial until the host
  reports `canRequestAds: true` from Google's User Messaging Platform. Ad IDs are Google TEST ids until production ids exist.
- Account deletion: in-app control at Account & privacy, then `/account/delete` (public URL for the Play console form).
  Deletion starts at once (all sessions end) and the account is erased after a 30-day grace period unless the person
  signs in again.
- Sign-in is Cumulus ID only; Google and Apple appear inside Cumulus ID. The page has no Google or Apple SDK.
- Privacy policy: https://infinitumcorporation.ai/privacy-policy (linked in the page).
- HRVST "always on, no opt-in" collection would need a consent gate before store review (see PROGRESS.md). Today it is off.
