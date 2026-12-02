# Labyrinth *LBRNTH — build progress

## 2026-12-02 (feat/labyrinth-8h-claude-build)

Done:
- Tests green on Windows: `operator.test.ts` checks the 0600 snapshot mode only on POSIX (Windows has no mode bits).
  Full workspace `pnpm install` is needed for `auth.test.ts`, which imports every product's `labyrinth.ts`.
- Google AdMob for mobile hosts: `src/ads.ts` (`LABYRINTH_ADMOB`, Google TEST ids, publisher check,
  interstitial frequency cap) and the Infinitum ads bridge hook in `public/app.js` (Android `InfinitumAds`,
  iOS `infinitumAds`). No layout change. See docs/LBRNTH-BUILD.md, Mobile ads.
- HRVST usage collection: HRVST's collector embedded as `public/hrvst-usage.js` (app `lbrnth`), served at
  `/labyrinth/assets/hrvst-usage.js`; `src/usage.ts` validates `HRVST_USAGE_ENDPOINT` and widens the CSP only
  for that origin. Off by default (no HRVST host in the repo). See docs/LBRNTH-BUILD.md, HRVST usage collection.
- Tests: `ads.test.ts`, `usage.test.ts`, `page-hooks.test.ts` (runs the real page script against a fake DOM:
  bridge messages, interstitial cap, no repository data in usage events), UI CSP/meta tests.

- `deploy-config.test.ts`: every `${VAR}` in deploy/labyrinth/compose.yaml is documented in
  environment.example, which keeps the master key, entitlements and HRVST endpoint empty; HRVST stays off by default.
- Verified green on this branch: lbrnth 70 tests + typecheck, lbrnth-client 7, lbrnth-openclaw 7 + build,
  apps/lbrnth-host 10 + typecheck.
- Reviewed origin/feat/labyrinth-complete-build, feat/lbrnth-postgres-host, feat/lbrnth-integrations,
  docs/lbrnth-yandex: their changes are older versions of code this branch already carries (diffs against HEAD are
  mostly deletions), so nothing was brought in.

- Final check at end of the 8-hour session (2026-12-02): lbrnth 70/70 tests pass, typecheck clean; branch in
  sync with origin.

Open:
- LABYRINTH production AdMob app and units (create in AdMob, replace TEST ids in `src/ads.ts` and `public/app.js`).
- A host app with a WebView ads bridge; today's +SPCTR and Cumulus Mail Android apps use Chrome Custom Tabs.
- A real HRVST host for `HRVST_USAGE_ENDPOINT`, listing the Labyrinth host origins in `HRVST_USAGE_ORIGINS`.
- `origin/labyrinth-issuer-tokens` is marked "merge at cut-over, not before"; not brought in.
