# Labyrinth *LBRNTH — build progress

## 2026-12-03 round check: gates green, stale iOS note corrected (feat/labyrinth-8h-claude-build)

No product code changed in this round. It re-verifies the head and corrects the record.
- Verified: `packages/lbrnth` `pnpm test` 149/149 and `pnpm typecheck` clean; `packages/cid` `pnpm test` 66/66 and
  `pnpm typecheck` clean.
- Android gate, `apps/lbrnth-android`: `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. Debug APK
  installed on TECNO KM4 (14840705AJ005129) with `adb install -r` ("Success"), launched with `monkey`, process alive
  (pid 31924), 0 `FATAL EXCEPTION` in logcat.
- Correction: an earlier note said `apps/cumulus-apple` had no in-app "Delete account" control. It does: `App/IDView.swift`
  has the `delete-account-button` with a confirmation dialog that opens `<idOrigin>/account/delete`. Swift cannot be compiled
  on this Windows machine, so that file was reviewed by reading only.
- Still open, needs William: production AdMob IDs, the real https Labyrinth host, the HRVST consent decision for store builds,
  and the live ID server redeploy (Google/Apple, provider hint, deletion page, Apple credentials).

## 2026-12-03 Labyrinth Android CI gate and store-rules pass (feat/labyrinth-8h-claude-build)

Done:
- CI: `.github/workflows/lbrnth-android.yml` runs `:app:assembleDebug :app:testDebugUnitTest :app:lintDebug` for
  `apps/lbrnth-android` on changes to that app only (runner `vars.CI_RUNNER || 'ubuntu-latest'`, concurrency cancels superseded
  PR runs, no cron). Before this, the Labyrinth Android host had no CI job; only the local gate ran it.
- Android gate re-run from clean test state: `apps/lbrnth-android` `assembleDebug`, `cleanTestDebugUnitTest testDebugUnitTest`,
  `lintDebug` BUILD SUCCESSFUL. Debug APK installed on TECNO KM4 (14840705AJ005129), launched, pid alive, 0 `FATAL EXCEPTION`.
- Android gate re-run for `apps/veil-android/android`: `assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (veil.aar
  already present; the `preBuild` hook regenerates it when missing). Debug APK `app.infinitum.veil` installed, launched, pid alive,
  0 `FATAL EXCEPTION`.
- Docs: `docs/launch/cumulus-suite.md` said the ID site "still shows Amazon Cognito sign-in". The code removed Cognito on
  2026-11-18; the wording now says the live server runs an older build that still lists it.
- Verified before this commit: `packages/lbrnth` `pnpm test` 149/149 and `pnpm typecheck` clean; `packages/cid` `pnpm test` 66/66
  and `pnpm typecheck` clean.

Store-rule status (STORE-LAUNCH-RULES.md), for LABYRINTH:
- Section 0 (Cognito): done in code; remaining hits are guards and tests that prove Cognito is not offered.
- Section 1 (Cumulus ID with Google and Apple inside it): done. The LABYRINTH sign-in offers Cumulus ID and "create one", and shows
  Google or Apple only when the server reports them. `provider=google|apple` is implemented in `packages/cid/src/product-idp.ts`.
- Section 2 (in-app account deletion): the LABYRINTH page has the control and links `https://id.cumuluscloud.app/account/delete`.
  The live ID server must be redeployed before that page exists there (needs William's OK).
- Section 3 (privacy): `docs/play-data-safety.md` matches the code. UMP runs before any ad request (`LabyrinthActivity`).
  No LABYRINTH iOS target exists, so there is no `PrivacyInfo.xcprivacy` for it.
- Section 4 (platform): targetSdk 35, `bundleRelease` builds, only the INTERNET permission is declared; AdMob's AD_ID permission
  is merged by the AdMob SDK.
- Section 5 (HRVST): unchanged. No consent gate was added and no new no-consent collection was added. A store build that sets
  `HRVST_USAGE_ENDPOINT` needs a consent gate first; the endpoint is unset today, so nothing is sent.

Open, needs William (also queued in `_WILLIAM-6H-QUEUE.md`):
- Apps in this repo with their own store listings, `apps/cumulus-apple`: there is no in-app "Delete account" control (store
  rule 2). Its Swift sources cannot be compiled on this Windows machine (no Swift toolchain), so no change was made there.
- Production AdMob app and unit IDs for LABYRINTH (TEST ids stay in `packages/lbrnth/src/ads.ts` and the Android build file).
- The real https LABYRINTH host and the real HRVST endpoint. Neither exists in a repo, so neither is set.
- HRVST consent decision for store builds, and the live ID server redeploy (Google/Apple, provider hint, deletion page).

## 2026-12-03 HRVST collector sync and gate re-run (feat/labyrinth-8h-claude-build)

Done:
- HRVST collector: `packages/lbrnth/public/hrvst-usage.js` was an older 154-line copy, although its header said
  "copied unchanged". It now matches HRVST's current `src/collector/hrvst-usage.js` (HRVST repo commit 34f83d2). The
  `HRVSTUsage.init({ app, endpoint, token })`, `track`, `enable`, `clear` contract and `POST <endpoint>/events` are unchanged for
  this page. `src/ui-assets.generated.ts` was regenerated with `scripts/ui-assets.ts`.
- Collection is still always on, with no opt-in and no off switch. Store-review consent gate: see the open item below.
- Verified: packages/lbrnth `pnpm test` 149/149, `pnpm typecheck` clean. packages/cid `pnpm test` 66/66, `pnpm typecheck` clean.
- Android gate, apps/lbrnth-android: `./gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (no Android file changed).
- Section 0 (Cognito): no Cognito sign-in path, provider, COGNITO_* setting or Amplify/Cognito dependency in code; pnpm-lock.yaml has
  no Cognito or Amplify entry. Remaining hits are guards and tests (`social.test.ts`, `id-provider.http.test.ts`,
  `cumulus-apple` configuration tests) and docs that say it was removed.
- Section 1 (provider hint): `packages/cid/src/product-idp.ts` reads `provider=google|apple` on the authorize request, runs
  `/api/auth/oauth/<provider>/start?next=<same authorize request>`, and drops the hint from the resumed request. Tested in
  `apps/spectre/src/server/id-provider.http.test.ts`. An unenabled or unknown provider falls back to the sign-in page.

Open (needs William; not blocking the build):
- Production AdMob app and unit IDs. TEST ids are in use and marked `test: true`.
- HRVST consent gate for store builds. HRVST collects always on with no opt-in, and the store rules (section 5) call that a
  conflict with App Store 5.1.1/5.1.2 and Play User Data policy. Before any store build that sets `HRVST_USAGE_ENDPOINT`, a
  consent screen and ATT on iOS must gate collection. Do not add new no-consent collection.
- Live ID server redeploy (it still shows Cognito from an older build and has no Apple credentials). Needs his OK.
- Store signing and the iOS target. There is no Labyrinth iOS target yet, so there is no Labyrinth `PrivacyInfo.xcprivacy`.

## 2026-12-03 Android gate with release bundle (feat/labyrinth-8h-claude-build)

No product code changed in this step; it re-verifies the head before the push.
- apps/lbrnth-android: `gradlew bundleRelease testDebugUnitTest lintDebug assembleDebug` BUILD SUCCESSFUL (exit 0, 0 failed
  tasks). The release bundle is built unsigned (no signing config; release keys stay with the operator). Nothing committed.
- Device TECNO KM4 (14840705AJ005129): debug APK installed with `adb install -r` ("Success"), launched, process alive
  (pid 28272), 0 `FATAL EXCEPTION` in logcat.
- packages/lbrnth `pnpm test` 149/149, `pnpm typecheck` clean. packages/cid `pnpm test` 66/66, `pnpm typecheck` clean.
- Section 0 (Cognito): unchanged; remaining hits are guards/tests and docs only.
- Still open (needs William, see _WILLIAM-6H-QUEUE.md): production AdMob IDs, the real Labyrinth page URL, the real HRVST
  endpoint, the HRVST consent gate for store builds, the live ID server redeploy, and store signing.

## 2026-12-03 store-rules and Android gate re-check (feat/labyrinth-8h-claude-build)

No product code changed in this step; the head was re-checked against STORE-LAUNCH-RULES.md and the Android gate.
- Section 0 (Cognito): re-checked by search across packages/cid, apps/spectre, apps/cumulus-apple, packages/lbrnth, the
  Labyrinth page, package.json files and pnpm-lock.yaml. No Cognito sign-in path, provider, COGNITO_* setting or
  Amplify/Cognito dependency is offered. Remaining hits are guards and tests that prove Cognito is not offered, and docs
  that say it was removed. No user records touched.
- Section 1 (Cumulus ID): `GET /api/auth/providers` gates Google/Apple on the sign-in screen; the direct
  `provider=google|apple` authorize hint is in packages/cid and tested. The live ID server is not redeployed (needs William).
- Section 3 (privacy): docs/play-data-safety.md and docs/LBRNTH-STORE.md exist. The Labyrinth Android app has no
  PrivacyInfo.xcprivacy because there is no Labyrinth iOS target yet; the only iOS manifest in the repo is apps/cumulus-apple.
- Section 4 (Android): AndroidManifest declares only INTERNET; allowBackup=false; usesCleartextTraffic=false;
  compileSdk and targetSdk 35; minSdk 26.
- Tests: packages/lbrnth `pnpm test` 149/149 and `pnpm typecheck` clean. packages/cid `pnpm typecheck` clean and
  `pnpm test` 66/66.
- Android gate, apps/lbrnth-android: `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. The debug APK was
  installed on the connected TECNO KM4 (14840705AJ005129) with `adb install -r`, launched, process alive (pid 27589), and
  0 `FATAL EXCEPTION` in logcat.
- Still open, needs William (see _WILLIAM-6H-QUEUE.md): production AdMob app and unit IDs (TEST IDs in use), the HRVST
  consent gate before any store build that sets `HRVST_USAGE_ENDPOINT`, the real HRVST host, the live ID server redeploy
  with Apple credentials, and the store signing items.
- Nothing built is committed.

## 2026-12-03 verification round (feat/labyrinth-8h-claude-build)

No product code changed in this step; it re-verifies the current head before the push.
- Section 0 (Cognito): still no sign-in path, provider, COGNITO_* setting or Amplify/Cognito dependency. Remaining hits are
  guards and tests that prove Cognito is not offered, and docs that say it was removed.
- packages/lbrnth: `pnpm test` 149/149 pass, `pnpm typecheck` clean.
- packages/cid: `pnpm test` 66/66 pass, `pnpm typecheck` clean.
- Android gate (apps/lbrnth-android, the Labyrinth host; targetSdk 35): `gradlew assembleDebug testDebugUnitTest lintDebug`
  BUILD SUCCESSFUL. Debug APK installed on the connected TECNO KM4 (14840705AJ005129), launched, process alive (pid 26897),
  0 `FATAL EXCEPTION` in logcat.
- Still open (needs William, see _WILLIAM-6H-QUEUE.md): production AdMob IDs (TEST ids in use), the real `/labyrinth` URL
  for `-PlabyrinthUrl`, the real HRVST endpoint, the HRVST consent gate for store builds, and the live ID server redeploy.
- Nothing built is committed.

## 2026-12-03 cross-platform cid test runner (feat/labyrinth-8h-claude-build)

Done:
- `packages/cid` `pnpm test` failed on Windows: the script used POSIX shell (`$(find ...)`, `[ -n ... ]`) and pnpm runs it
  through cmd.exe. It now calls `packages/cid/scripts/test.mjs`, which runs the same steps (all `src/**/*.test.ts`, the
  copied-repo and remote-repo social/cid passes, and postgres when `CID_TEST_PG_URL` is set).
- Verified: cid tests exit 0 (125 cases, 124 pass, 1 skipped, 0 fail; the copied-repo and remote-repo passes 66/66 each);
  cid typecheck clean; lbrnth 149/149 + typecheck clean.
- No Cognito, HRVST or Android code changed in this step.

## 2026-12-03 02:11 MSK round check (feat/labyrinth-8h-claude-build)

Checked, no product code changed this round:
- Section 0 (Cognito): no Cognito sign-in path, provider, dependency or Amplify package remains in packages/cid, apps/spectre,
  the Labyrinth page or pnpm-lock.yaml. Remaining hits are the guards and tests that prove Cognito is not offered
  (`social.test.ts`, `id-provider.http.test.ts`, `cumulus-apple` configuration tests) and docs that say it was removed.
- Labyrinth host: `pnpm test` 149/149 and `pnpm typecheck` clean (packages/lbrnth).
- Android gate, Labyrinth target `apps/lbrnth-android` (app.infinitum.lbrnth, targetSdk 35): `assembleDebug`,
  `testDebugUnitTest` (up to date, passed earlier) and `lintDebug` BUILD SUCCESSFUL. Debug APK installed on the connected
  TECNO KM4 (14840705AJ005129), launched, process alive, 0 `FATAL EXCEPTION` in logcat. Nothing built is committed.
- Origin Labyrinth branches reviewed against HEAD, nothing brought in:
  - `feat/lbrnth-postgres-host`, `feat/labyrinth-complete-build`, `feat/lbrnth-integrations`: superseded. HEAD already has
    `apps/lbrnth-host` with `pg.ts`, `worker.ts` and `move-cli.ts`, and the Labyrinth deploy and runtime. Cherry-picking the older
    commits would conflict with newer code and re-add removed paths.
  - `origin/labyrinth-issuer-tokens`: its own commit message says "MERGE AT CUT-OVER, NOT BEFORE" (+SPCTR client mode at the
    Cumulus://ID cut-over). Not merged now; it waits for that cut-over.
  - `fix/lbrnth-ui-embedded`, `fix/lbrnth-relay-redirect`, `feat/lbrnth-openclaw`: already in HEAD.
- Store-review items still open (need William): HRVST consent gate for any store build that sets `HRVST_USAGE_ENDPOINT`
  (see docs/play-data-safety.md); live ID server redeploy (needs his OK); AdMob production IDs (TEST IDs in use).

## 2026-12-03 store launch rules (feat/labyrinth-8h-claude-build)

Done:
- Cumulus ID (packages/cid, served by apps/spectre): authorize accepts `provider=google|apple`, starts that provider when
  enabled, then resumes the same authorize request; otherwise the normal sign-in page. Tests in id-provider.http.test.ts.
- Account deletion: `CidService.requestAccountDeletion` (signs out everywhere, 30-day grace, sign-in cancels),
  `accountsDueForDeletion` (erasing is an operator step, nothing automatic), `POST /api/account/delete`, public `/account/delete`
  page, deletion mails in packages/cumulus. Labyrinth page: "Account & privacy" panel with privacy policy link, Delete account
  link and Ad privacy choices; sign-in screen names Google/Apple only if `/api/auth/providers` lists them.
- Ads: no ad request until the host reports UMP consent (`window.infinitumAdsConsent`); `nonPersonalized` forwarded; docs/LBRNTH-STORE.md,
  docs/play-data-safety.md.
- Store review would need a consent gate for HRVST: Labyrinth's HRVST collector is off unless `HRVST_USAGE_ENDPOINT` is set; any
  host that sets it in a store build needs disclosure plus consent (and ATT if it tracks). Code unchanged.
- Not redeployed: the live ID server still runs the older build (needs William's OK), so direct Google/Apple buttons are not added.

## 2026-12-03 branch compare (feat/labyrinth-8h-claude-build)

Done:
- `compare(repo, base, head)`: versions only `head` has (newest first, max 200 with `aheadTotal`/`truncated`), how many only
  `base` has (`behind`, merge parents followed) and the nearest common version. Read-only (`repo:read`). Across service, CID
  session, HTTP `compare`, `lbrnth-client` and a "Compare branches" form in the existing Branches & tags panel (no restyle).
- Verified: lbrnth 136/136 + typecheck, lbrnth-client 7/7 + typecheck, lbrnth-openclaw 10/10, apps/lbrnth-host 10/10.
- Android gate (apps/veil-android, unchanged): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL; debug APK
  installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.

## 2026-12-03 branch rename (feat/labyrinth-8h-claude-build)

Done:
- `renameBranch(repo, from, to, expectedHead)`: moves a branch name (commits and tags keep their ids). Refused: `main`,
  a taken or identical name, unknown branch, protected branch (unprotect first), stale head. Across service, CID
  session, HTTP `rename-branch`, `lbrnth-client` and a "Rename branch" form in the existing Branches & tags panel (no restyle).
- Verified: lbrnth 133/133 + typecheck, lbrnth-client 7/7 + typecheck, apps/lbrnth-host 10/10.
- Android gate (apps/veil-android, unchanged): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL; debug APK
  installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.

## 2026-12-03 restore (feat/labyrinth-8h-claude-build)

Done:
- `restore(repo, { branch, commit, path, expectedHead, message? })` brings a file, or every file under a folder, back to
  its content in an earlier version as a new commit (history never rewritten); paths that version lacked are removed.
  Across service, CID session, product client (path stays inside `products/<product>/`), HTTP `restore`,
  `lbrnth-client` and a "Bring the open file back to the selected version" button in the existing history panel (no
  restyle; counts toward the AdMob interstitial cap like a commit; HRVST records only product/ok/status). Refused:
  nothing to change, path in neither version, unknown commit, stale head, protected branch, reader role.
- Verified: lbrnth 130/130 + typecheck, lbrnth-client 7/7 + typecheck, lbrnth-openclaw 10/10, apps/lbrnth-host 10/10 + typecheck.
- Android gate (apps/veil-android, unchanged): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL; debug APK
  installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.

## 2026-12-03 cherry-pick (feat/labyrinth-8h-claude-build)

Done:
- Cherry-pick: `Labyrinth.cherryPick` copies one non-merge commit (from any branch) onto another branch as a new
  commit. Shares a new `#threeWay` helper with `revert` (non-overlapping text edits combine line by line; anything
  else is a `conflict` listing paths, nothing written). Refuses merge commits, commits already on the target, stale
  heads, protected branches, empty messages and no-op picks. Session `cherryPick`, HTTP `cherry-pick`, client
  `cherryPick`, and a "Copy version" form in the existing history panel (no restyle; counts toward the AdMob
  interstitial cap like a commit; HRVST records only product/ok/status). Tests in `merge.test.ts` and `page-hooks.test.ts`.
- Verified: lbrnth 112/112 + typecheck, lbrnth-client 7/7 + typecheck, lbrnth-openclaw 9/9, apps/lbrnth-host 10/10.
- Android gate (apps/veil-android, unchanged): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL; debug APK
  installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.

## 2026-12-03 later (feat/labyrinth-8h-claude-build)

Done:
- Revert: `Labyrinth.revert` undoes one non-merge commit on a branch with a new commit (history never rewritten).
  Paths go back to the parent's version when the branch still holds the commit's version; non-overlapping text edits
  made since are combined line by line; anything else is a `conflict` listing paths, nothing written. Refuses merge
  commits, versions not on the branch, stale heads, protected branches and no-op reverts. Session `revert`, HTTP
  `revert`, client `revert`, and a "Revert version" form in the existing history panel (no restyle; counts toward the
  AdMob interstitial cap like a commit; HRVST records only product/ok/status). Tests in `merge.test.ts` and
  `page-hooks.test.ts`.
- Verified: lbrnth 107/107 + typecheck, lbrnth-client 7/7 + typecheck.
- Android gate (apps/veil-android, unchanged): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL; debug APK
  installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.

## 2026-12-03 (feat/labyrinth-8h-claude-build)

Done:
- Text search in a version: `Labyrinth.search` (case-insensitive literal match, no regex so a query cannot stall the
  host; 1-200 characters on one line; max 200 matches with `truncated`; binary, NUL, invalid UTF-8 and files over
  1 MiB counted in `skipped`), session `search`, HTTP `search`, client `search`, and a search form in the existing
  "Version history & changes" panel (existing markup/styles). Tests in `merge.test.ts` (service + HTTP).
- OpenClaw plugin: read-only `labyrinth_search` tool (on by default) searches the agent's own `products/openclaw/`
  files in the latest version of a branch; other products' matches are dropped before the model sees them.
  Manifest regenerated; 9/9 tests, build passes.
- Verified: lbrnth 101/101 + typecheck, lbrnth-client 7/7, lbrnth-openclaw 9/9 + build, apps/lbrnth-host green.
- Android gate (only Android target is apps/veil-android; unchanged): `assembleDebug`, `testDebugUnitTest` (NO-SOURCE)
  and `lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected TECNO KM4, launched, process alive,
  no FATAL EXCEPTION in logcat. No APK, AAR or keystore committed.

## 2026-12-02, 12-hour session (feat/labyrinth-8h-claude-build)

Done:
- Protected branches: `setBranchProtection` (administrators), `protectedBranches` on repositories; protected branches
  refuse direct commits and deletion but accept merges; HTTP `protect-branch`, client `protectBranch`, a toggle in the
  Branches & tags panel. lbrnth 99/99, typecheck clean. No Android target changed.
- Branch deletion: `Labyrinth.deleteBranch` (never `main`, head-guarded with `expectedHead`, commits and tags kept),
  session handle, HTTP `delete-branch`, client `deleteBranch`, and a "Delete branch" form in the existing Branches &
  tags panel (no restyle). Tests: service, HTTP (identity claims refused), page. lbrnth 96/96, client 7/7,
  openclaw 8/8, lbrnth-host 10/10, typecheck clean. Android gate unchanged: no Android target changed in this step.
- Branch merges: `Labyrinth.merge`, session/HTTP `merge`, browser client `merge(repo, source, target, expectedHead,
  message?)`. Up-to-date and fast-forward detection; otherwise a file-level three-way merge against the nearest
  common ancestor. Merge commits store the source head as `merged`, hashed only when present, so every earlier
  commit id still verifies; integrity checks cover the merge parent. Conflicts list paths and write nothing.
- Line-level merge for text files both branches edited (`src/textmerge.ts`: Myers diff + diff3). Non-overlapping
  edits combine; overlaps conflict. UTF-8 only, no NUL, 1 MiB / 20,000 lines / 2,000 edits per side; line endings
  kept byte for byte. Binary artifacts are never line-merged.
- Workspace page: "Merge another branch into the selected branch" in the existing Branches & tags panel (existing
  markup and styles, no restyle). HRVST records it as `do.merge` (product/ok/status only); a clean merge counts
  toward the AdMob interstitial cap like a commit.
- OpenClaw plugin: new read-only `labyrinth_changes` tool (on by default, like the other reads) shows what one
  version changed in the agent's own `products/openclaw/` files with line patches; other products' paths are
  filtered out and patch text is capped at 64 KiB per call. Manifest regenerated; 8/8 tests, build passes.
- OpenClaw plugin deliberately has no merge tool: a merge rewrites the whole tree, and the plugin promises the agent
  only touches `products/openclaw/`.
- Line diffs: `diff(..., { patch: true })` (HTTP/client `patch: true`) adds a unified patch per text file
  (`unifiedPatch` in `src/textmerge.ts`; null for binary/oversized; 1 MiB total). "Compare selected version to its
  parent" now shows them in the existing changes panel. Patches are checked by re-applying them to random inputs.
- Tests: `merge.test.ts`, `textmerge.test.ts` (Myers checked against a DP LCS on random inputs), page merge flow;
  shared CID test session moved to `test-setup.ts` so importing it no longer re-runs `auth.test.ts`.

Verified:
- lbrnth 89/89 tests (after line diffs; 86/86 at the merge push), typecheck clean; lbrnth-client 7/7; lbrnth-openclaw 7/7 + build; apps/lbrnth-host 10/10.
- `pnpm security:labyrinth`: 0 advisories, 0 secret hits. `pnpm pack:labyrinth`: both tarballs packed.
- Android gate (only Android target in the repo is apps/veil-android; Labyrinth has none):
  `scripts/build-apk.sh` (gomobile AAR + `assembleDebug` + `assembleDebugAndroidTest`) BUILD SUCCESSFUL;
  `testDebugUnitTest` passes (module has no unit-test sources); `lintDebug` failed on MissingTranslation for
  `geo_routing` in 8 locales. Added the translations; lint now passes. Debug APK installed on the connected
  TECNO KM4, `app.infinitum.veil/.MainActivity` launched and resumed, no FATAL EXCEPTION in logcat.
  Built with NDK 28.2.13676358 (the one installed; BUILD.md pins 27.2). No APK, AAR or keystore committed.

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

## 2026-12-02 late (feat/labyrinth-8h-claude-build): veil.aar clean-checkout build

Done:
- `apps/veil-android/scripts/build-aar.sh` generates the gitignored `android/app/libs/veil.aar` (gomobile); `build-apk.sh` calls it.
- Gradle `:app:buildVeilAar` (Exec, only when the .aar is missing) is wired before `preBuild`, so a clean checkout builds
  with `./gradlew :app:assembleDebug`. Documented in apps/veil-android/BUILD.md; new `android` job in `.github/workflows/veil.yml`.
- Android gate on a real clean state (aar and sources jar deleted first): `assembleDebug`, `testDebugUnitTest`
  (NO-SOURCE) and `lintDebug` BUILD SUCCESSFUL (NDK 28.2.13676358). Debug APK installed on the TECNO KM4, launched,
  process alive, no FATAL EXCEPTION in logcat. No AAR, APK or keystore committed.

## 2026-12-03 (feat/labyrinth-8h-claude-build): per-file history

Done:
- `fileHistory(repo, branch, path, limit)` (first-parent chain, versions where the path was added, changed or deleted;
  limit 1-200 with `truncated`) across service, CID session, HTTP `file-history`, `lbrnth-client` and the workspace
  page ("Show versions that changed the open file", under Version history & changes). No layout restyle.
- Tests: service (limit, no-op rewrite skipped, delete, unknown path/branch), HTTP (identity claims refused), page.
  lbrnth 115/115, typecheck clean; lbrnth-client 7/7; lbrnth-openclaw 9/9 + build.

## 2026-12-03 (feat/labyrinth-8h-claude-build): line blame

Done:
- `blame(repo, commit, path)` (which version introduced each line of a UTF-8 text file, following first-parent
  history) across service, CID session, HTTP `blame`, `lbrnth-client` and the workspace page ("Show which version
  wrote each line of the open file", under Version history & changes). Core is `blameText` in `src/textmerge.ts`
  (Myers line matching carried back through the file's versions; untraceable lines are attributed to the version
  where tracing stopped). Binary/oversized files are refused with `invalid`. No layout restyle.
- Tests: `blameText` against a brute-force replay of random edit histories, service (rewrites, deletion and
  recreation, CRLF, missing final newline, errors), HTTP (identity claims refused). lbrnth 121/121, typecheck clean;
  lbrnth-client 7/7 + typecheck.
- Android gate (apps/veil-android, the only Android target): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD
  SUCCESSFUL; debug APK installed on the connected TECNO KM4, launched, process alive, no FATAL EXCEPTION in logcat.

## 2026-12-03 (feat/labyrinth-8h-claude-build): OpenClaw blame tool

Done:
- OpenClaw plugin: read-only `labyrinth_blame` tool (on by default) shows which version wrote each line of one of
  the agent's own text files in the latest version of a branch (path confined to `products/openclaw/`, 2000 lines
  per call, only id/message/date of versions returned). Manifest regenerated; lbrnth-openclaw 10/10 + typecheck + build.

## 2026-12-03 (feat/labyrinth-8h-claude-build): rename / move

Done:
- `rename(repo, { branch, from, to, expectedHead, message? })` moves a file, or every file under a folder, in one
  commit across service, CID session, product client (`rename`, paths stay inside `products/<product>/`), HTTP
  `rename`, `lbrnth-client` and the workspace page ("Rename file" next to Delete file, existing button style).
  Contents are not rewritten (same object hashes). Refused: missing source, existing destination (or a file or
  folder in its way), folder into itself, stale head, protected branch, reader role. Max 1000 paths per rename.
- Tests: service (file, folder, every refusal, reader), HTTP (product confinement, identity claims), page (prompt,
  request body, cancel sends nothing). lbrnth 126/126, typecheck clean; lbrnth-client 7/7; apps/lbrnth-host 10/10.

- Android gate for the rename push (apps/veil-android): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL;
  debug APK installed on the connected TECNO KM4, launched, process alive, no FATAL EXCEPTION in logcat.

- Android gate for the store-rules push (apps/veil-android): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL;
  debug APK installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.
- Verified: lbrnth 141/141 + typecheck, lbrnth-client typecheck, cid 120 pass, spectre 238 pass + typecheck, cumulus 20/20.

## 2026-12-03 (feat/labyrinth-8h-claude-build): repository rename and delete

Done:
- `renameRepository(repo, name)` and `deleteRepository(repo, confirmName)` (administrators, `repo:admin`) across service, CID
  session, HTTP `rename-repository` / `delete-repository`, `lbrnth-client` and a "Repository settings" panel on the workspace
  page (existing styles; delete asks for the repository name to be typed). Delete removes versions, branches, tags and stored
  objects; the audit chain keeps a `repository.delete` entry. This also gives the account/data deletion path a repository-level
  step. Store-review note: HRVST collection (kept as is) would need a consent gate in store builds.
- Tests: service (names, conflicts, scope, audit, storage emptied), HTTP (identity claims refused), page (prompt, exact-name
  confirmation). lbrnth 145/145, typecheck clean.
- Android gate for the repository rename/delete push (apps/veil-android): `assembleDebug`, `testDebugUnitTest` (NO-SOURCE), `lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.

## 2026-12-03 (feat/labyrinth-8h-claude-build): download a version as a ZIP

Done:
- `archive(repo, commit, folder)` builds an uncompressed, deterministic ZIP (`src/zip.ts`, node:zlib CRC-32, no new dependency)
  of the files under a folder of one version, content hashes verified first, max 5000 files / 16 MiB, across service, CID
  session, HTTP `archive`, `lbrnth-client` and a "Download this version as a .zip" button under Version history & changes
  (existing button style, no layout change).
- Tests: stored-ZIP round trip through the central directory with CRC checks, determinism, prefix-only matching, errors,
  16 MiB capacity refusal, HTTP (identity claims refused, folder required), page download. Store-review note unchanged: HRVST
  collection would need a consent gate in store builds.
- Android gate for the ZIP download push (apps/veil-android): `assembleDebug`, `testDebugUnitTest` (NO-SOURCE), `lintDebug` BUILD SUCCESSFUL; debug APK installed on the connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.
- Verified: lbrnth 149/149 + typecheck, lbrnth-client 7/7 + typecheck, lbrnth-openclaw 10/10.

## 2026-12-03 (feat/labyrinth-8h-claude-build): direct Google and Apple sign-in links

Done:
- The workspace sign-in section gains "Continue with Google" and "Sign in with Apple" links (hidden by default). They show only
  for providers that `GET /api/auth/providers` returns, and start `/api/auth/oauth/<provider>/start?next=/labyrinth` on the
  hosted Cumulus ID (no app-local Google/Apple SDK). Nothing is hard-coded as available.
- Store-review note: for iOS store builds the Apple link should use Apple's official button artwork (logo); the page shows the
  text only, no asset was invented. HRVST collection (kept as is) would still need a consent gate in store builds.
- Android gate (apps/veil-android): `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL; debug APK installed on the
  connected TECNO KM4, launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.
- Verified: lbrnth 149/149 + typecheck.

## 2026-12-03 (feat/labyrinth-8h-claude-build): store launch rules, Cumulus ID iOS app

Done (apps/cumulus-apple, the iOS/macOS Cumulus app; LABYRINTH page unchanged):
- Cognito: no sign-in path, provider, COGNITO_* setting or Amplify dependency remains in packages/cid, apps/spectre or the
  LABYRINTH page. Guards that reject a Cognito issuer and tests that prove Cognito is not offered are kept. No user records
  touched; the live ID server was not redeployed.
- Sign-in screen: "Sign in with Cumulus://ID" and "Create a Cumulus://ID" (`prompt=create` on the authorize request, new
  `createAccount` option with a test), and the line "Use your Cumulus://ID, Google or Apple account." Google and Apple are
  chosen inside Cumulus://ID; no app-local SDK.
- Account deletion: Account section in the ID screen with a confirmation dialog that opens `<id origin>/account/delete`.
- Privacy: `App/Resources/PrivacyInfo.xcprivacy` (no tracking; email, name, user ID and user content, app functionality only;
  no required-reason APIs used directly) added to the app target's Resources phase.
- `ITSAppUsesNonExemptEncryption` = false (only standard HTTPS/PKCE crypto). William should confirm this declaration.
- `DEVELOPMENT_TEAM = WBD4HHG5RP` on the app and UI-test configurations (Team ID is not secret).
- Not verified here: Swift build and `CumulusKitTests` (no Swift toolchain on this Windows machine). Run `swift test` and an
  Xcode build on a Mac before merging.

Store-review notes:
- HRVST collection (kept as is, no change) would need a consent gate in store builds; not added here.
- No Labyrinth native host exists yet; AdMob and UMP stay in the bridge (see docs/LBRNTH-STORE.md).

Android gate (apps/veil-android, the only Android target; no Android code changed in this step):
- `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (exit 0).
- Debug APK installed on the connected TECNO KM4 (device 14840705AJ005129), launched; process alive; 0 FATAL EXCEPTION in logcat.
- No APK, AAR or keystore committed.

Verified: lbrnth 149/149 tests + typecheck (run before this step; no lbrnth code changed).

## 2026-12-03 Labyrinth native Android host with AdMob and UMP (feat/labyrinth-8h-claude-build)

Done:
- New `apps/lbrnth-android` (Gradle, AGP 8.7.3, compileSdk/targetSdk 35, minSdk 26): a WebView host for the `/labyrinth`
  page (`-PlabyrinthUrl=https://...`; empty means a "not configured" screen, no URL is invented). Only the configured
  host stays in the WebView (`UrlPolicy`); other links open outside; plain http only for localhost in debug.
- Ads: Google Mobile Ads and UMP. The `InfinitumAds` bridge answers the page's `consent-request`, `banner`,
  `banner-hide`, `interstitial` and `privacy-options` messages and calls `window.infinitumAdsConsent(...)`. Nothing loads
  until UMP reports `canRequestAds`. `AdPolicy` accepts only the configured app ID and the configured banner and
  interstitial units. Requests are non-personalized (no personalized-ads choice is recorded yet).
- All ad IDs are Google TEST ids (`ca-app-pub-3940256099942544...`), matching `packages/lbrnth/src/ads.ts`. No production
  AdMob credentials, signing keys or hosts were added. The release build is unsigned by design.
- Tests: `AdPolicyTest` 6/6 and `UrlPolicyTest` 5/5 (`testDebugUnitTest`). `lintDebug` clean.
- Gradle pins `lifecycle-runtime` 2.8.7 and `profileinstaller` 1.3.1 (the versions veil-android resolves). Without the pins,
  a clean resolve fetched 2.6.2 and 1.3.0 and failed on a TLS handshake with dl.google.com from this machine.
- Android gate: `assembleDebug`, `testDebugUnitTest`, `lintDebug` BUILD SUCCESSFUL. APK installed on the connected
  TECNO KM4, launched, process alive, 0 FATAL EXCEPTION. Logcat shows AdMob started with the TEST app ID and UMP ran.
  The page was not served (no Labyrinth host is configured), so the in-WebView ad flow is not yet exercised on a device.

Android gate for the other Android targets in this repo (run before this push):
- `apps/spectre/android/build-apk.sh`: built; installed; launched; no FATAL EXCEPTION.
- `apps/metatron-android/build.sh`: built; installed; launched; no FATAL EXCEPTION.
- `apps/veil-browser-android/scripts/build.sh` and `scripts/build.sh test`: built; tests passed; installed; launched; no FATAL EXCEPTION.
- `apps/cumulus-mail/android/build-apk.sh`: built, but the install failed with INSTALL_FAILED_UPDATE_INCOMPATIBLE (the
  signature on the device differs from the existing install). It was not uninstalled without confirmation, so the launch
  check is still open.
- Note: the veil-browser build script syncs `apps/veil-browser-android/src/main/assets/hub` and
  `apps/veil-web/public/lib/trackers.js` from veil-web. Those sync changes are not part of this commit and were restored.

Open:
- The Labyrinth page needs a real host for `labyrinthUrl` (operator decision). Until then the native host shows the
  "not configured" screen.
- Store review: HRVST (kept as is) still needs a consent gate in store builds, as noted above.
- Production AdMob app and unit IDs replace the TEST ids in `apps/lbrnth-android/app/build.gradle.kts` and `packages/lbrnth/src/ads.ts`.

## 2026-12-03 (feat/labyrinth-8h-claude-build): store-rule audit and Android gate re-run
- Section 0 (Cognito): re-checked. No Cognito sign-in path, provider, COGNITO_* setting or Amplify/Cognito dependency remains;
  remaining mentions are docs and guards/tests that prove Cognito is not offered. Nothing new to remove.
- docs/play-data-safety.md: corrected. apps/lbrnth-android exists as the host app (it was wrongly described as absent).
- Android gate for apps/lbrnth-android re-run: `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL.
- Verified: lbrnth 149/149 + typecheck; cid social and product-idp tests 27/27.
- Store-review note: HRVST collection stays as is and still needs a consent gate in store builds (STORE-LAUNCH-RULES section 5).

## 2026-12-03 (feat/labyrinth-8h-claude-build): 8-hour round check, origin branches, store rules

Done (review and record; no product code changed in this step):
- Origin branches reviewed. `origin/feat/labyrinth-complete-build` (Nov 2026) and `origin/feat/lbrnth-postgres-host` are
  superseded: the durable Postgres store, `/health` liveness, onboarding and the repository workspace they add are already on
  this branch, and the rest of their diff is older code this branch has replaced. Nothing was cherry-picked. `origin/feat/lbrnth-openclaw`
  has no commits beyond this branch.
- Section 0 (Cognito): re-checked again; no sign-in path, provider, dependency or COGNITO_* setting is offered. Remaining
  mentions are the guards and tests that prove Cognito is not offered, and docs that say it was removed.
- Section 4 (Android targetSdk 35): every Android target in this repo declares 35 (lbrnth-android, veil-android, metatron-android,
  veil-browser-android; cumulus-mail's build script passes `--target-sdk-version 35`).
- Section 3 (privacy link): the LABYRINTH page links its privacy policy and the in-app Delete account control (page test); the
  Android host is a WebView of that page.
- veil.aar: `apps/veil-android/android/app/build.gradle.kts` already generates `libs/veil.aar` in a `preBuild` hook when it is
  missing (`scripts/build-aar.sh`); the .aar is gitignored and not committed.
- Verified this step: `pnpm test` in packages/lbrnth 149/149 pass; `pnpm typecheck` clean.

Still open (needs William; also listed in _WILLIAM-6H-QUEUE.md at 04:51 MSK):
- Production AdMob app and unit IDs for LABYRINTH. Until then the TEST ids in `packages/lbrnth/src/ads.ts` and
  `apps/lbrnth-android/app/build.gradle.kts` stay; no other product's units are reused.
- The real https `/labyrinth` URL for the Android host (`-PlabyrinthUrl`) and the real HRVST usage endpoint. Neither exists in a
  repo, so neither is set.
- HRVST consent gate for store builds (STORE-LAUNCH-RULES section 5). The code is unchanged until William decides.
- Cumulus ID `provider=google|apple` hint (packages/cid already implements it, see `product-idp.ts`); the live ID server still
  needs a redeploy with the Apple credentials, which needs William's OK.
- iOS: LABYRINTH has no iOS target in this repo, so no `PrivacyInfo.xcprivacy` is added for it here. The Cumulus iOS app has one.
- Android gate for this round (no Android code changed; run before the push): `apps/lbrnth-android` and `apps/veil-android/android`
  `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL (most tasks up to date). Both debug APKs installed on the
  connected TECNO KM4 (14840705AJ005129), launched, process alive, 0 FATAL EXCEPTION in logcat. Nothing built is committed.

## 2026-12-03 (feat/labyrinth-8h-claude-build): store-launch rules check, section 0 first
- Section 0 (Cognito): searched the whole repo (`cognito`, `amplify`, `COGNITO_*`). No Cognito or Amplify sign-in path,
  provider, dependency, lockfile entry or env example remains. The remaining hits are the guards and tests that prove
  Cognito is not offered (`packages/cid/src/social.test.ts`, `apps/spectre/src/server/id-provider.http.test.ts`), the
  Swift guard in `apps/cumulus-apple` that rejects a Cognito issuer, and docs saying it was removed. No user record was touched.
- Section 1 (Cumulus ID): `provider=google|apple` on the authorize request is implemented in `packages/cid/src/product-idp.ts`
  (starts `/api/auth/oauth/<provider>/start`, then resumes the same request). The LABYRINTH sign-in offers only
  "Sign in with Cumulus://ID" and "create one" and shows Google/Apple links only when the server reports them.
- Section 2 (account deletion): the LABYRINTH page links `/account/delete` from the in-app "Delete account" control (page test).
- Verified on this commit: `packages/cid` `pnpm test` 66/66 and `pnpm typecheck` clean; `packages/lbrnth` `pnpm test` 149/149
  and `pnpm typecheck` clean. No product code changed in this round.
- Still open, needs William (not invented here): production AdMob app and unit IDs (TEST ids stay in `packages/lbrnth/src/ads.ts`
  and `apps/lbrnth-android/app/build.gradle.kts`); the real https Labyrinth host; the HRVST consent decision for store builds
  (STORE-LAUNCH-RULES section 5); the live ID server redeploy with Apple credentials (needs his OK); LABYRINTH has no iOS target,
  so no `PrivacyInfo.xcprivacy` is added for it.

## 2026-12-03 (feat/labyrinth-8h-claude-build): delete-account link fixed; Android gate on TECNO KM4
- Fix: the in-app "Delete account" link on the LABYRINTH page was a relative `/account/delete`. The LABYRINTH host
  (`apps/lbrnth-host`) does not serve that path, so the link 404'd. It now points to the Cumulus://ID deletion page,
  `https://id.cumuluscloud.app/account/delete` (the ID server serves it through `PRODUCT_PAGES` and `account-delete.html`).
  It opens in a new tab like the privacy link. `public/index.html` changed; `src/ui-assets.generated.ts` was regenerated
  with `scripts/ui-assets.ts`; `src/ui.test.ts` asserts the absolute URL.
- Android gate, `apps/lbrnth-android`: `gradlew assembleDebug testDebugUnitTest lintDebug` BUILD SUCCESSFUL. Installed the debug
  APK on TECNO KM4 (14840705AJ005129) with `adb install -r`, launched `app.infinitum.lbrnth/.LabyrinthActivity`, process running,
  `adb logcat -d` shows 0 `FATAL EXCEPTION`.
- Verified: `packages/lbrnth` `pnpm test` 149/149, `pnpm typecheck` clean.
- Store-rule open item, unchanged: the Cumulus ID `/account/delete` page is served by the live ID server
  (`id.cumuluscloud.app`), which runs an older build; the deletion flow needs that redeploy (needs William's OK). Until then
  the link goes to the live page, which may not yet have the deletion control.

## 2026-12-03 (feat/labyrinth-8h-claude-build): round check, no product code change
- Sync: branch matches origin/feat/labyrinth-8h-claude-build at 8b4f466a before this round.
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 149/149 pass.
- Section 0 (Cognito): the only remaining hits are guards and tests that prove Cognito is not offered (`packages/cid/src/social.test.ts`,
  `apps/spectre/src/server/id-provider.http.test.ts`), the Swift issuer guard in `apps/cumulus-apple`, and docs saying it was removed.
- Code scan: no TODO, FIXME or "not implemented" markers in `packages/lbrnth/src`, `packages/lbrnth-client/src` or `apps/lbrnth-android`.
- Nothing was changed in code this round, so no Android gate was re-run. `apps/lbrnth-android` gate last passed in the 2026-12-03 round above.
- Still open, all waiting on William (see `_WILLIAM-6H-QUEUE.md`): production AdMob app and unit IDs (Google TEST IDs in use, marked `test: true`);
  the real https Labyrinth page URL for `-PlabyrinthUrl`; the real HRVST endpoint; the HRVST consent gate for store builds (STORE-LAUNCH-RULES
  section 5); the live ID server redeploy (Google/Apple providers, Apple credentials, `/account/delete`); store signing; and an iOS target,
  which LABYRINTH does not have.

## 2026-12-03 (feat/labyrinth-platform-8h): platform slice, items 7-8 start
- New `src/secret-scan.ts` (item 8): secret scanning for pushed content. Fixed detectors (GitHub, AWS key IDs, PEM private
  keys, Slack, Stripe live keys, Google API keys, npm tokens, generic credential assignments). A finding carries the path,
  line, column, a redaction marker and a SHA-512 fingerprint, never the secret. Binary and oversized files are reported as
  skipped, not passed. Allowlists are by fingerprint. Not yet wired into push or the web UI.
- New `src/webhooks.ts` (item 7): webhook delivery signatures, `t=<ms>,v1=<HMAC-SHA-512>` over `"<t>.<raw body>"`, with a
  5-minute replay window and timing-safe comparison. Secrets under 32 bytes are refused. Each org signs with its own secret.
  Not yet wired into a delivery queue.
- Tests: `secret-scan.test.ts` (7) and `webhooks.test.ts` (7), including tenant-secret isolation and tamper/replay cases.
  Test fixtures build token-shaped strings at runtime so no secret-shaped literal is committed.
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `node --test src/*.test.ts` 164/164 pass. The package has no lint script,
  so no lint step ran. The 512-bit encryption work belongs to the main Labyrinth loop and is not touched here.
- New `src/ci.ts` (item 5): workflow discovery for `.labyrinth/workflows` and `.github/workflows` (`.yml`/`.yaml` only; a
  `.labyrinth` file shadows a same-named `.github` file; traversal, absolute and backslash paths are rejected), `runs-on`
  resolution for the one allowed shape `${{ vars.NAME || 'default' }}` (unknown expressions fail closed; this is how
  CI_RUNNER routes to ubuntu-latest or the self-hosted runner), and a required-check rollup for PR gating (missing = pending,
  failure or error dominates, the latest status per context wins). YAML parsing is not added; the caller parses.

## 2026-12-03 (feat/labyrinth-platform-8h): packages registry policy (item 6), first slice
- New `src/packages.ts` (item 6): npm and generic package name rules, strict semver, tenant namespacing (an npm publish must use the
  organization's own `@<org-slug>/` scope), storage keys that always include the organization id, immutable versions, and
  npm-style `sha512-` integrity digests with verification. Pure logic; storage and HTTP routes are not wired yet.
- `PackagePolicyError` stores `code` as a plain field (the `erasableSyntaxOnly` typecheck rejects constructor parameter properties).
- Tests: `packages.test.ts` 7/7. `pnpm typecheck` clean. The package has no lint script, so no lint step ran.
- Item 8 follow-up: `assertPushClean` in `src/secret-scan.ts` is the push gate. Any finding blocks the push, and so does a text
  file over the scan limit (never passed unchecked). Binary files are reported as skipped and do not block. The error names
  paths and rule labels, never values. Tests: 3 new cases in `secret-scan.test.ts`. Not yet called by the push route in `service.ts`.
- Verified: `packages/lbrnth` typecheck clean; full `pnpm test` run before this commit (181/181 pass).

## 2026-12-03 (feat/labyrinth-platform-8h): secret-scan push gate wired into commits (item 8)
- `service.ts` `#preflightCommit` now runs `assertPushClean` over every new or changed file in a commit, before any
  state is cloned or written. A finding, or a text file over the scan limit, refuses the commit with code `invalid`.
  The message names the path, line and rule label, never the value. Deletions are not scanned.
- Test: `labyrinth.test.ts` "push gate" (secret refused, message has no value, head and file unchanged).
- Verified: `pnpm typecheck` clean; `pnpm test` run before commit (see the commit message round).
- Still open for item 8: an allowlist for reviewed fingerprints (option exists in `secret-scan.ts`, not yet configurable per
  org), signed-commit verification, dependency alerts, and code-scanning upload.

## 2026-12-03 (feat/labyrinth-platform-8h): webhook delivery policy (item 7)
- New `src/webhook-delivery.ts`: `assertWebhookUrl` (public HTTPS only; no credentials, fragment, non-default port, IPv6
  literal, private/reserved IPv4 or local-only host name, so a tenant cannot aim deliveries at the host network),
  `buildWebhookDelivery` (JSON body capped at 256 KiB, event-name check, signed with the org's own secret, `Labyrinth-Event`
  and `Labyrinth-Delivery` headers), `attemptWebhookDelivery` (one POST: `redirect: "error"`, 10 s timeout, response body
  cancelled unread, only the status is reported), and a retry policy: network, 408, 429 and 5xx retry on a fixed backoff
  (1 min, 5 min, 30 min, 2 h, 12 h; six attempts total); other 4xx and redirects are final.
- Tests: `webhook-delivery.test.ts` 8/8 (SSRF ranges, tenant secret isolation, tamper, retry classes, backoff, fetch options).
- Not yet wired: a per-org webhook registry, a delivery queue that persists attempts, and the webhook admin API. Those need
  storage schema changes and are the next item-7 slice.

## 2026-12-03 (feat/labyrinth-platform-8h): dependency alerts (item 8)
- New `src/dependency-alerts.ts`: matches a repository's locked packages against a supplied advisory list (the module never
  fetches advisories). Ranges are a strict semver subset (`<`, `<=`, `>`, `>=`, `=` over x.y.z, comma-separated). Pre-release,
  build metadata, caret, tilde and wildcard syntax are refused so a bad advisory fails closed. Alerts sort critical first.
- `lockedPackagesFromPackageLock` reads `package-lock.json` (lockfileVersion 2 or 3), keeping registry packages with plain
  versions and skipping workspace links, git and file sources.
- Tests: `dependency-alerts.test.ts` 4/4.
- Not yet wired: a per-repository alert endpoint and advisory feed storage. The feed source is an open decision for William
  (which advisory database Labyrinth should sync from).

## 2026-12-03 (feat/labyrinth-platform-8h): signed-commit verification (item 8)
- New `src/commit-signatures.ts`: Ed25519 over `lbrnth-commit-v1:<commit id>` (the commit id already hashes tree, parent,
  author, message and time). A signature verifies only against keys registered to the commit's author, so one tenant's key
  cannot vouch for another tenant's commits. Non-Ed25519 keys are refused. Results are labelled: unsigned, malformed,
  unsupported key, unknown key for author, bad signature, verified (with a key fingerprint, never the key).
- Tests: `commit-signatures.test.ts` 5/5, with ephemeral keys generated per run.
- Not yet wired: key registration per member (needs a Cumulus ID key-directory contract, an open item for William) and a
  verification field on commit reads.
## 2026-12-03 (feat/labyrinth-8h-claude-build): 512-bit at-rest envelope lbrnth-enc-v2
- Storage now writes `lbrnth-enc-v2`: 64-byte org keys from HKDF-SHA-512, AES-256-GCM then ChaCha20-Poly1305 cascade (two
  independent 96-bit nonces, both tags verified on read). Snapshot digests use SHA-512. This is 512-bit key material, not an AES-512 cipher.
- v1 snapshots (AES-256-GCM, 32-byte keys) still load with the legacy key; any save rewrites every org as v2 (migration by save).
- Tests in `src/cipher512.test.ts`: v1 to v2 migration, bit-flip tampering fails on both layers, wrong-org key fails, nonce uniqueness.
- Migration `supabase/migrations/20261203_lbrnth_enc_v2.sql` widens the `org_snapshots` envelope check to accept 24/32-byte v2 rows.
  Not applied to any live database here.
- Verified: `packages/lbrnth` `pnpm test` 157/157, `pnpm typecheck` clean.
- Direction (William, 3 Dec 2026): Labyrinth is Infinitum's own GitHub. `packages/lbrnth/README.md` now says so and states what
  exists today (server core, no anonymous reads, public visibility planned). Git smart-HTTP, web app, PRs, issues and the rest
  of the GitHub feature set are not implemented yet; they are the next slices.

## 2026-12-03 (feat/labyrinth-8h-claude-build): round check, baseline re-verified
- Section 0 (Cognito): re-checked by search. No Cognito sign-in path, provider, COGNITO_* setting or Amplify dependency is offered.
  Remaining hits are guards and tests that prove Cognito is not offered (`packages/cid/src/social.test.ts`,
  `apps/spectre/src/server/id-provider.http.test.ts`), the Swift issuer guard in `apps/cumulus-apple`, and docs that say it was removed.
  Nothing new to remove, and no user record was touched.
- Verified on this commit: `packages/lbrnth` `pnpm test` 157/157 pass and `pnpm typecheck` clean; `packages/cid` `node scripts/test.mjs` 66/66 pass.
- Not started in this round: git smart-HTTP (priority 1), the web-app pieces, PRs and issues. Each is a multi-slice feature and needs its own
  design, tests and isolation proof before code lands. Next slice: a smart-HTTP `info/refs` advertisement behind Cumulus://ID auth with
  per-organization tenant checks.
- Still open, waiting on William (see `_WILLIAM-6H-QUEUE.md`): production AdMob IDs, the real Labyrinth https host, the real HRVST endpoint,
  the HRVST consent decision for store builds, and the live ID server redeploy.

## 2026-12-03 (feat/labyrinth-platform-8h): code-scanning SARIF intake (item 8), first slice
- New `src/code-scanning.ts`: parses SARIF 2.1.0 from a repository's CI and normalizes results to rule, level, message, a
  repository-relative path and line. Strict input: other SARIF versions, no runs, more than 20 runs, more than 5000 results
  and documents over 8 MiB are refused. Artifact URIs with a scheme, an absolute path, backslash, NUL or `..` segment are refused
  with `CodeScanError`, so an upload cannot point readers at another tenant's files. Unknown levels become `warning`; control
  characters are stripped from text fields.
- Tests: `code-scanning.test.ts` 5/5.
- Not yet wired: the upload route, per-repository storage of findings and the PR status check. That needs the service and schema
  changes that come with the next item-8 slice.
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 212/212 pass.

## Ship checklist (3 Dec 2026, 48-hour ship request)

Done and verified on feat/labyrinth-platform-8h:
- Section 0 Cognito: no sign-in path, provider, `COGNITO_*` setting or Amplify dependency is offered (`grep` over the repo;
  remaining hits are guards and tests that prove Cognito is not offered, and docs that say it was removed).
- `pnpm typecheck` clean and `pnpm test` 212/212 for `packages/lbrnth` (run on this commit).
- `pnpm audit --prod` at the repo root: 0 advisories across 118 production dependencies.
- Auth on every command route: `labyrinthCommand` authenticates the session before reading the body (`http.ts`, `node.ts`,
  `host.ts`, `apps/lbrnth-host/src/worker.ts`).
- Release notes: `packages/lbrnth/RELEASE-NOTES.md`.

Open, not yet done in this round:
- GitHub reports 4 high Dependabot alerts on the default branch (`main`). They were not checked on this branch; run the audit
  against `main` before the merge.
- Rate limits on the LABYRINTH worker (`apps/lbrnth-host`): none in code. Cloudflare rate-limit rules are a dashboard step.
- The GitHub-parity feature set (git smart-HTTP, web app, PRs, issues, Actions runner, packages routes, Pages) is not built.
  William must decide the ship scope: a limited first release (git hosting, repositories, sign-in) versus the full feature set.
- Store rules (STORE-LAUNCH-RULES.md): HRVST always-on collection needs a consent gate before any store build. Not changed here
  because section 5 is an open decision for William. Store builds of this product would need that gate.
- Cumulus ID `provider=google|apple` hint and the live ID server redeploy are in infinitum-nexus, outside this repo.
- Apple, Google Play and AdMob credentials are William's to supply. None were invented.

## 2026-12-03 (feat/labyrinth-platform-8h): command rate limits (ship checklist, priority 3)
- New `src/rate-limit.ts`: sliding-window limiter, 120 requests per identity per minute (`LABYRINTH_RATE_LIMIT`), memory
  bounded to 10 000 identities per isolate (oldest evicted). Identities are SHA-512 hashed; raw tokens are never map keys.
- Wired into `apps/lbrnth-host/src/worker.ts` (keyed by bearer token, or `cf-connecting-ip` when unauthenticated) and
  `src/node.ts` (keyed by token, or socket address). Both check before reading the body and return 429 with `Retry-After`.
- Limits are per isolate or per process. The edge rate-limit rule on the Worker remains the global cap; that is a dashboard
  step for William (see the queue).
- Tests: `rate-limit.test.ts` 7/7 (limit, sliding window, Retry-After, identity isolation, bounded memory, hashed keys, config checks).

## 2026-12-03 (feat/labyrinth-platform-8h): merge origin/main (#365 merged) to unblock CI
- PR #369 was `DIRTY` (conflicts with main), so GitHub ran no `pull_request` checks. Merged `origin/main` (includes #365) with a plain
  merge. The one conflict in `apps/spectre/src/server/app.ts` `serveStatic` keeps both changes: the `/account/delete` page mapping
  from this branch and main's `signin.html` for the ID sign-in route.
- `apps/spectre/src/server/labyrinth-host.http.test.ts` now applies `20261203_lbrnth_enc_v2.sql` as the other lbrnth tests do.
  It failed with `org_snapshots_nonce_check` because the host writes v2 rows.
- Verified: spectre full suite 242 pass, 0 fail, 3 skipped (need `CID_TEST_PG_URL`); typecheck clean for lbrnth, lbrnth-client,
  lbrnth-openclaw, cid, spectre and lbrnth-host.

## 2026-12-03 (feat/labyrinth-platform-8h): code-scanning upload and stored results (item 8)
- `code-scanning.ts`: `codeScanRecord` builds a stored record (commit, tools, counts over every finding, total, truncated,
  first 500 findings). At most 20 records per repository, newest kept.
- `Repository.codeScans` (optional, so older snapshots load unchanged) lives inside the encrypted organization snapshot.
- Service: `uploadCodeScan` (writers only, validates the commit, SARIF 2.1.0 strict parse) and `codeScans` (readers,
  optional commit filter). Both run through the audit path. The audit records the action and repository, never the findings.
- Routes: `code-scan` (`repo`, `commit`, `sarif`) and `code-scans` (`repo`, optional `commit`) in `http.ts`; session wrappers in `auth.ts`.
  The SARIF body bypasses the 4000-character text limit and is still bound by the 2 MiB HTTP limit and the parser's 8 MiB limit.
- Tests: `code-scan-store.test.ts` 7/7 (upload and read, filter, writer-only, tenant isolation, invalid input, record cap,
  counts beyond the stored cap, audit without content) plus the existing parser tests.
- Not yet wired: the PR status check that reads these records (needs the PR checks path from the item-5 CI work).

## 2026-12-03 09:12 MSK (feat/labyrinth-platform-8h): status check for the ship request
- Committed the item-8 code-scanning storage slice (`e201f486`): upload and read routes, encrypted snapshot storage, tenant isolation and cap tests.
- Verified on this commit: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 228/228 pass; root `pnpm audit --prod`: no known vulnerabilities.
- Section 0 (Cognito) re-checked: no sign-in path, provider, `COGNITO_*` setting or Amplify dependency is offered. Remaining hits are guards and tests.
- Cumulus ID `provider=google|apple` hint is implemented in `packages/cid/src/product-idp.ts` and covered by `apps/spectre/src/server/id-provider.http.test.ts`. Earlier notes that said it was outside this repo are stale.
- Still open for this product (needs William or a later slice):
  - Ship scope: limited first release (git hosting, repositories, sign-in) or the full GitHub-parity feature set.
  - Edge rate-limit rule on the Worker (dashboard step); per-isolate limiter is in code.
  - PR status check for code-scanning results (needs the item-5 checks path).
  - Live ID server redeploy (needs his OK) and Apple/Google/AdMob credentials (his to supply).
  - HRVST consent gate before any store build (section 5 decision).

## 2026-12-03 (feat/labyrinth-platform-8h): commit statuses and the code-scanning gate (items 5 and 8)
- New `src/commit-status.ts`: status contexts (`[A-Za-z0-9._/-]`, 1 to 100 characters, no empty or `..`-style segments), the four
  states, plain-text descriptions (control characters replaced, 140 characters at most), the code-scanning gate and the rollup.
  The rollup reuses `rollupRequiredChecks` from `ci.ts`; with no required list every reported context is required, and no
  statuses at all is `pending`, never a pass.
- Service: `setCommitStatus` (writers) and `commitStatuses` (readers, optional required list). Statuses live on the repository
  inside the encrypted organization snapshot, capped at 500 per repository with the newest kept. Both run through the audit path,
  which records the action and repository only.
- A code-scanning upload now also sets the `labyrinth/code-scanning` status on its commit: failure when any error-level finding
  exists, success otherwise. The upload response includes `status`.
- Routes: `commit-status` (`repo`, `commit`, `context`, `state`, `description`) and `commit-statuses` (`repo`, `commit`), with
  session wrappers in `auth.ts`.
- Tests: `commit-status.test.ts` and `commit-status-store.test.ts` (21 total): context and state validation, description limits,
  latest-per-context, rollup cases, gate behaviour, tenant isolation (another organization gets an error), the 500 cap.
- Not yet done: the PR status check that reads these results on a pull request (it needs the item-3 pull request model on this
  branch) and a Labyrinth UI panel for statuses.
- Verified: `pnpm typecheck` clean; `pnpm test` 240/240 for `packages/lbrnth`.

## 2026-12-03 (feat/labyrinth-platform-8h): dependency alerts wired to the API (item 8)
- `dependency-alerts.ts` already matched a repository's `package-lock.json` against an advisory list, but nothing reached it.
  It is now reachable: `Labyrinth.dependencyAlerts` (readers, `repo:read`) reads the lockfile at one commit, verifies the
  object hash, parses it and matches it. Route `dependency-alerts` (`repo`, `commit`) in `http.ts`; wrapper in `auth.ts`.
- Advisories come only from `LabyrinthOptions.advisories`, a list the operator loads from a trusted source. Labyrinth does not
  fetch advisories. Each entry is validated when the service starts; a malformed list refuses startup (`invalid`).
- With no list configured the response says `advisorySource: "none"` and returns no alerts. It never reports a clean repository
  when no advisory source was checked.
- Missing lockfile is `not_found`; an unsupported lockfile version is `invalid`; another organization cannot reach the repository.
- Tests: `dependency-alerts-store.test.ts` 6/6.
- Verified: `packages/lbrnth` `pnpm typecheck` clean, `pnpm test` 246/246 (was 240); `apps/spectre` `pnpm typecheck` clean.
- Not done: the advisory feed itself (an operator decision: which source, and who reviews it). Until one is configured, the
  alert list is empty by design and the response says so.
- Stale notes corrected: the code-scanning upload and read routes already existed in `http.ts`.
- CI on commit 02be551a (feat/labyrinth-platform-8h), checked with `gh run watch`: CI, Labyrinth Android, Labyrinth runtime,
  cumulus-apple, VEIL, Cumulus Cloud Drive and FABRIC all completed with success (runs 47052138479, 47052138568, 47052138599 and
  the others on that commit). Earlier runs on b0ccf463 were cancelled by a newer push (concurrency), not failed.
- Android on this branch: `./gradlew :app:testDebugUnitTest :app:lintDebug` BUILD SUCCESSFUL.
- Still open for ship, all William's: the scope decision, the Worker rate-limit rule, the HRVST consent decision, the advisory
  source, store credentials, and the live ID server redeploy (see `_WILLIAM-6H-QUEUE.md`).

## 2026-12-03 (feat/labyrinth-platform-8h): ship checklist re-verified (corrects the open list above)
- Verified on this commit's tree: `packages/lbrnth` `pnpm typecheck` clean and `pnpm test` 246/246; `packages/cid` `pnpm typecheck`
  clean and `pnpm test` 66/66 (includes "Amazon Cognito sign-in is removed").
- Section 0 (Cognito): re-checked by search. Remaining hits are guards and tests, and docs that say it was removed. None of them
  offers sign-in. No user record was touched.
- Corrections to the open list above: command rate limits are in code (`rate-limit.ts`, with its test). The Labyrinth page's
  "Delete account" link points at `https://id.cumuluscloud.app/account/delete`, which the ID server serves (`apps/spectre`
  `app.ts`, `POST /api/account/delete`). The privacy link and the ad privacy choices control are present in `ui.test.ts`.
- Store rules still open, all William's: the HRVST consent gate (section 5), the ID server redeploy with Apple and Google
  credentials, production AdMob IDs, store accounts, and the ship scope decision (see `_WILLIAM-6H-QUEUE.md`).

## 2026-12-03 (feat/labyrinth-platform-8h): webhook administration (item 7)
- New `src/webhook-admin.ts`: event allowlist (`push`, `pull_request`, `commit_status`, `repository.create`, `repository.delete`),
  endpoint URL checked with the delivery policy (`assertWebhookUrl`), a 256-bit secret per endpoint from `randomBytes`, a cap of
  20 endpoints per organization.
- Service: `createWebhook`, `webhooks`, `deleteWebhook` (organization administrators only, `repo:admin`). The secret is returned
  once by `createWebhook`; listings and the audit log never carry it. Secrets sit in the organization's encrypted snapshot.
- Routes: `webhook-create`, `webhooks`, `webhook-delete` in `http.ts`; session wrappers in `auth.ts`.
- Tests: `webhook-admin.test.ts` 9/9 (secret shown once, per-endpoint secrets, policy refusals, event validation, cap, duplicate
  URL, writer and reader refusals, cross-organization isolation).
- Verified: `packages/lbrnth` `pnpm typecheck` clean, `pnpm test` 255/255; `apps/spectre` `pnpm typecheck` clean.
- Not done: the event emitter that queues signed deliveries (`buildWebhookDelivery` and `attemptWebhookDelivery` exist but no
  producer calls them yet), a delivery log, and a test ping. Until the producer exists, registered endpoints receive nothing.

## 2026-12-03 (feat/labyrinth-platform-8h): webhook event emitter and delivery runner (item 7, follows the admin slice above)
- The earlier "not done" note is now done in code. `push`, `commit_status`, `repository.create` and `repository.delete` queue one
  pending delivery per subscribed endpoint (`Labyrinth` `#emit`). The queued record holds event metadata only (ids, branch,
  context, state, repository name); file content is never queued. `pull_request` was removed from the event list because nothing emits it yet.
- Queue lives in the encrypted organization snapshot (`webhookQueue`), capped at 1000 items (oldest dropped). Deleting an endpoint
  discards its pending items.
- `webhook-runner.ts` `deliverDueWebhooks`: signs each attempt with the endpoint's own secret and a fresh timestamp, sends it with
  the existing policy (no redirects, 10 s limit), and records the result. Retryable failures follow the policy delays
  (1 min, 5 min, 30 min, 2 h, 12 h), other 4xx answers drop at once. The delivery id is stable across retries.
- `dueWebhookDeliveries` and `recordWebhookAttempt` are system entry points on the service and are NOT in `http.ts`. Secrets appear
  only there.
- Tests: `webhook-runner.test.ts` (signed delivery verifies, metadata only, tenant isolation, retry timing, drop on 404, final attempt,
  endpoint deletion, queue cap) and `webhook-admin.test.ts`: 17/17 across both files.
- Verified: `packages/lbrnth` `pnpm typecheck` clean, `pnpm test` 263/263; `apps/spectre` `pnpm typecheck` clean.
- Not done: the host timer that calls `deliverDueWebhooks` (in `apps/lbrnth-host` the Node host and the Worker need a scheduled trigger;
  that is an infrastructure choice, so it is not wired yet). Deliveries queue until that runs. The audit log does not record each attempt.


## 2026-12-03 (feat/labyrinth-platform-8h): webhook delivery timer wired in both hosts (item 7)
- Closes the "host timer" gap from the previous entry. `LabyrinthHost.deliverWebhooks()` reloads committed state, sends the due
  deliveries with `deliverDueWebhooks`, and commits the recorded attempts in one transaction. It is queued behind commands, so
  it never overlaps a request. A lost commit race sends nothing new to record, so those deliveries go out again on a later run
  (at-least-once; the delivery id is stable).
- Node host (`apps/lbrnth-host/src/main.ts`): `scheduleWebhookDeliveries(host)` runs every 60 seconds, unref'd, stopped on SIGTERM.
- Worker (`apps/lbrnth-host/src/worker.ts`): `scheduled` handler, and `triggers.crons: ["* * * * *"]` in `wrangler.jsonc`.
  A run that finds nothing due only reads committed state.
- Tests: `postgres.test.ts` "the webhook timer sends due deliveries once, and the record survives a restart" (a second instance
  finds nothing due; the body carries no file content). `packages/lbrnth` 264 typecheck clean; `apps/lbrnth-host` 10/10.
- Still not done: a delivery log and a test ping in the UI; `pull_request` events (no producer yet).
- Cost note for William: the every-minute cron runs one Postgres connection per minute on the US Worker (Workers Paid plan).

## 2026-12-03 (feat/labyrinth-platform-8h): repository secrets for workflows (item 5)
- New `src/secrets.ts`: names match `^[A-Z_][A-Z0-9_]{0,99}$`, `GITHUB_`, `LABYRINTH_`, `LBRNTH_` prefixes and the name `CI` are reserved,
  values are 1 byte to 16 KiB of UTF-8 with no NUL, at most 100 secrets per repository. Existing names can always be replaced.
- Service: `setSecret` and `deleteSecret` (repository administrators, `repo:admin`), `secrets` (readers, names and timestamps only).
  Values are stored in the repository record inside the encrypted organization snapshot, the same protection as file content.
- The audit entry records `secret.set:<NAME>` and never the value. No API returns a value. A runner entry point is NOT built yet
  (no workflow runner exists), so nothing can read a value today. Org-level secrets are not built.
- Routes: `secret-set` (`repo`, `name`, `value`; bypasses the text limit like code-scan), `secret-delete`, `secrets`.
- Tests: `secrets.test.ts` 5/5 (name and value rules, admin-only writes, names-only listings, audit without value, tenant isolation,
  the 100 cap).
- Verified: `packages/lbrnth` typecheck clean, full suite 269/269; `apps/lbrnth-host` and `apps/spectre` typecheck clean.

## 2026-12-03 (feat/labyrinth-platform-8h): releases with assets (item 6)
- New `src/releases.ts`: one release per existing tag (the tag itself never changes), name 1 to 200 characters, notes up to
  20 000 characters, no control characters, 200 releases per repository, 25 assets per release.
- Assets are base64 bodies of 1 MiB at most (so they fit the 2 MiB request limit), stored by SHA-256 in the repository objects
  inside the encrypted organization snapshot, so the org byte budget applies. Asset names: letters, digits, `.`, `_`, `-`.
  Duplicate names are refused. Download re-checks the digest before returning bytes.
- Service: `createRelease`, `updateRelease`, `deleteRelease`, `releases`, `uploadReleaseAsset`, `releaseAsset`. Writers change releases
  (`repo:write`), readers list and download. Deleting a release removes its asset bytes only if no commit tree or other release uses them.
- Routes: `release-create`, `release-update`, `release-delete`, `releases`, `release-asset-upload`, `release-asset`.
- Not built: draft releases, larger assets (would need streamed storage), release pages in the web UI, and the packages registry.
- Tests: `releases.test.ts` 5/5 (asset rules, tag rules and text limits, writer-only changes, duplicate names, tenant isolation,
  shared-object safety on delete). `packages/lbrnth` typecheck clean, full suite 274/274; `apps/lbrnth-host` and `apps/spectre` typecheck clean.

## 2026-12-03 (feat/labyrinth-platform-8h): packages registry wired to the API (item 6)
- `package-registry.ts`: npm and generic packages, immutable versions (a version is never replaced), npm names scoped to the
  publishing organization's slug (another tenant's scope or an unscoped name is refused), gzip check for npm tarballs, 1 MiB per
  file, 500 packages per organization, 1000 versions per package. Integrity is `sha512-` SRI computed at publish time.
- Bytes are stored in the organization's own `packageObjects` (SHA-256 keyed) inside the encrypted snapshot. Downloads re-check the
  size, SHA-256 and SRI before returning bytes.
- Service: `publishPackage` and `deletePackageVersion` (writers publish; administrators delete), `packages` and `packageFile`
  (readers). Audit entries record coordinates only, never bytes.
- Routes: `package-publish`, `packages`, `package-file`, `package-delete` in `http.ts`; session wrappers in `auth.ts`.
- Tests: `package-registry.test.ts` 6/6 (scope rules, gzip and size limits, writer-only publish, immutability, cross-tenant
  isolation, shared-bytes safety on delete, unknown kind).
- Verified: `packages/lbrnth` typecheck clean, `pnpm test` 280/280; `apps/spectre` and `apps/lbrnth-host` typecheck clean.
- Not built: the npm registry wire protocol (`npm install` from Labyrinth needs a packument route), container images, and a UI.

## 2026-12-03 (feat/labyrinth-platform-8h): organization code search (item 7)
- New `src/code-search.ts`: literal, case-insensitive search over the default branch (`main`) of every repository in ONE
  organization. The service passes only that organization's repositories, so no other tenant can appear in results.
- Service `searchCode` (reader role or above, audited as `search.code` with no query text in the log). Route `code-search`
  in `http.ts`; session wrapper `searchCode` in `auth.ts`.
- Budgets: 200 matches, 20 000 files, 64 MiB scanned, 1 MiB per file. Binary, NUL-containing and non-UTF-8 files are
  counted in `skipped`. Empty repositories are counted in `repositoriesSkipped`, not as errors. Feature branches are not searched.
- Tests: `code-search.test.ts` 11/11 (query rules, order and line numbers, regex characters are plain text, default-branch
  only, cross-tenant isolation, non-member refusal, audit without query text, limits and truncation, skipped blobs, empty repo).
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 291/291 (was 280 before this slice); `apps/spectre` and
  `apps/lbrnth-host` `pnpm typecheck` clean.
- Not done: search across non-default branches, symbol or regex search, and an index (the scan is linear in repository size).

## 2026-12-03 (feat/labyrinth-platform-8h): npm packument (item 6)
- New `src/npm-protocol.ts` (pure): packument document from stored npm versions, semver precedence, `latest` tag rule (highest
  release, prereleases only when no release exists), tarball file names `<bare>-<version>.tgz`, and request-path parsing for
  `/name`, `/@scope/name`, `/@scope%2fname` and tarball paths. `npm-protocol.test.ts` 10/10.
- Service `npmPackument(cid, org, name, origin)` (readers, `repo:read`): origin must be https, or http on localhost; other
  tenants' packages are not found; non-members are refused. Command `npm-packument` in `http.ts`. `npm-packument.test.ts` 3/3.
- Not built: the GET routes themselves. Labyrinth's HTTP surface is POST commands, so `npm install` needs the hosts to map
  `GET /<name>` and `GET /<name>/-/<file>` to these functions with a bearer token. Those host changes are not in this slice.
- Verified: `packages/lbrnth` `tsc` clean; full suite 304/304 (was 291). `apps/lbrnth-host` typecheck clean.

## Ship checklist (3 Dec 2026, item 4 status for this slice)
- Done and tested: items 5 (secrets, admin-only, names-only), 6 (releases, packages registry, npm packument), 7 (code search,
  webhooks), 8 (dependency alerts, secret scan, code-scanning intake, commit signatures).
- Needs William: (1) the host GET routes for npm (or a decision to ship npm later); (2) whether any runner may receive secret
  values; (3) whether release assets above 1 MiB are needed (streamed storage); (4) the HRVST consent decision (store rule 5);
  (5) approval to merge and deploy (nothing merged or deployed here); (6) live `id.cumuluscloud.app` redeploy with Apple/Google
  credentials (Apple credentials are documented as created 2026-12-03; the .p8 is not in git).
