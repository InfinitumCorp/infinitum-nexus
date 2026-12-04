## Ship checklist (updated 2026-12-04, feat/labyrinth-8h-claude-build)

Release notes: `packages/lbrnth/RELEASE-NOTES.md`.

## 2026-12-04 gate re-run and open-gap record (feat/labyrinth-8h-claude-build)

Verified on this head (no product code changed in this round):
- `packages/lbrnth`: `pnpm typecheck` clean; `pnpm test` 248/248 pass, 0 fail.
- `packages/cid`: `pnpm typecheck` clean; `pnpm test` 132 pass, 0 fail (1 skipped).
- `apps/lbrnth-host`: `pnpm typecheck` clean; `pnpm test` 10/10 pass.
- Cognito: still no sign-in path, provider, `COGNITO_*` setting or Amplify/Cognito dependency. Remaining hits are guards and
  tests that prove Cognito is not offered (`packages/cid/src/social.test.ts`, `apps/spectre/src/server/id-provider.http.test.ts`,
  `apps/cumulus-apple` issuer guard), and docs that say it was removed.
- 512-bit key material (`lbrnth-enc-v2`): present in `src/cipher512.ts` with tests; README documents it as a two-cipher cascade
  with HKDF-SHA-512, not AES-512.

Still open, not started in this round:
- Git smart-HTTP pack transfer (clone, fetch, push). Only the `info/refs` advertisement exists and it declares
  `object-format=sha256`. A pack writer and reader need a storage mapping from Labyrinth's commit and tree records to git
  objects, and that mapping waits on the object-format decision queued for William. Not started to avoid a half-built protocol.
- Public anonymous reads. `src/model.ts` states that this build serves reads only to authenticated members of the owning
  organization. Making `public` repositories readable without sign-in changes the tenant-isolation model, so it waits on
  William's decision, not an implementation guess.

| Item | Status |
|---|---|
| Clean build, typecheck, tests (lbrnth 230/230, cid 66/66) | Done, verified this round |
| Android debug build, unit tests, lint; install and launch on device | Done, verified this round (`app.infinitum.lbrnth`, pid alive, 0 FATAL) |
| Cognito removed from sign-in paths, providers, settings and dependencies | Done; remaining hits are guards, tests and docs |
| Cumulus://ID sign-in with Google and Apple inside it (provider hint) | Done in `packages/cid`; live ID server not redeployed |
| In-app account deletion control | Done in the Labyrinth page and Android host; live `/account/delete` needs the ID redeploy |
| 512-bit key material (`lbrnth-enc-v2`) with v1 to v2 migration | Done; tests cover tampering, wrong org, nonce uniqueness, migration |
| AdMob (Android) with Google TEST ids marked `test: true` | Done; production ids needed |
| HRVST collection hooks | Present, always on; no store consent gate added (see Needs William) |
| Git smart-HTTP pack transfer (clone, fetch, push) | NOT done: answers 501; blocked on object-format decision |
| Public anonymous reads | NOT done |

Needs William (also queued in `C:\Users\1\Documents\GitHub\_WILLIAM-6H-QUEUE.md`):
1. Production AdMob app id and ad unit ids for Labyrinth (TEST ids in use until then).
2. HRVST decision: consent gate before any store build, or always-on for non-store builds only (STORE-LAUNCH-RULES.md section 5).
3. Live Cumulus://ID server redeploy (Google, Apple provider hint, `/account/delete`, Apple credentials). Needs his OK.
4. Git object-format decision (SHA-256 object ids versus git's SHA-1 default) before smart-HTTP pack transfer.
5. Store signing: Android upload key; Apple team signing for any Labyrinth iOS target.
6. Merge, deploy and release decisions. Nothing here is merged or deployed.

## 2026-12-03 (feat/labyrinth-8h-claude-build): baseline re-check, no code change

- Verified: `packages/lbrnth` typecheck clean, `pnpm test` 230/230. `packages/cid` typecheck clean, `pnpm test` 132 pass, 0 fail (1 skipped). `apps/lbrnth-host` typecheck clean, `pnpm test` 10/10.
- Section 0 (Cognito): re-searched. Only guards and tests that prove Cognito is not offered, plus docs. Nothing new to remove.
- Git smart-HTTP: still only the `info/refs` advertisement. `git clone` and `push` stay 501. Pack transfer is blocked on the wire-format decision queued for William (SHA-256 object ids versus git's SHA-1 default). Not started.
- Remaining open items, all waiting on William (see `_WILLIAM-6H-QUEUE.md`): production AdMob IDs, the real Labyrinth https host, the real HRVST endpoint and consent gate, the live ID server redeploy, the git object-format decision, store signing.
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

## 2026-12-03 (feat/labyrinth-8h-claude-build): git smart-HTTP ref advertisement (slice 1 of priority 1)
- New `src/git-protocol.ts`: pkt-line encoding, `info/refs` advertisement for `git-upload-pack` and `git-receive-pack`, Basic-auth token parsing, and the `/git/<org>/<repo>.git/...` path match.
- `Labyrinth.gitRefs` (service.ts) reads branches and tags through the existing audited `#run` path: upload needs `repo:read`, receive needs `repo:write`. Default HEAD is `main` when it exists.
- `LabyrinthHost` command `git-refs` takes `expectedOrg`. The token's organization must equal the URL organization, otherwise 403. `serveGitHttp` (host.ts) is routed from `apps/lbrnth-host/src/server.ts` at `GET /git/<org>/<repo>.git/info/refs`.
- Not implemented, answered 501 after auth: `POST git-upload-pack` and `POST git-receive-pack`. So `git clone` does NOT work yet. Pack negotiation and pack generation/ingest are the next slice.
- Design finding: Labyrinth commit ids are SHA-256 hex (64 chars), not git's default SHA-1. The advertisement declares `object-format=sha256`. Stock git clients need a sha256 repository format to use it, so the wire format needs a decision before pack work starts.
- Tests: `src/git-protocol.test.ts` (7 tests, pkt-line, advertisement shape, invalid refs refused, Basic token, path) and `src/git-refs.test.ts` (4 tests, tenant isolation across client orgs, receive needs write, denied read refuses).
- Verified: `packages/lbrnth` `pnpm typecheck` clean, `pnpm test` 168/168 pass. `apps/lbrnth-host` `pnpm typecheck` clean, `pnpm test` 10/10 pass.

## 2026-12-03 (feat/labyrinth-8h-claude-build): docs follow the new direction
- `docs/LBRNTH-BUILD.md` no longer says Labyrinth has "no public repository mode". It states the direction (Infinitum's own GitHub),
  private-by-default repos, and that git smart-HTTP has only the ref advertisement (`clone` and `push` answer 501).
- Verified before this docs change: `packages/lbrnth` `pnpm typecheck` clean, `pnpm test` 157/157 (exit 0). Docs-only, no code changed.
- Android: veil.aar Gradle `preBuild` hook (`apps/veil-android/android/app/build.gradle.kts`, `scripts/build-aar.sh`) is already in place; no change this round.
- Still open, waiting on William (see `_WILLIAM-6H-QUEUE.md`): production AdMob IDs, the real Labyrinth https host, the real HRVST endpoint,
  the HRVST consent gate for store builds, the live ID server redeploy, and store signing.

## 2026-12-03 (feat/labyrinth-8h-claude-build): round check, git wire-format decision queued
- Sync: branch matches origin/feat/labyrinth-8h-claude-build at the start of this round (8602adfa).
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 168/168 pass (exit 0).
- Section 0 (Cognito): unchanged. Only guards and tests (`packages/cid/src/social.test.ts`, `apps/spectre/src/server/id-provider.http.test.ts`) and docs remain.
- Blocker for git clone and push (priority 1): Labyrinth commit ids are SHA-256, but stock git expects SHA-1 object ids. Queued to William in `_WILLIAM-6H-QUEUE.md`
  (option a: sha256 repos only; option b: SHA-1 git object ids alongside SHA-256 content ids). The format was not changed. `POST git-upload-pack` and `git-receive-pack` still answer 501.
- No product code changed this round, so no Android gate was re-run here. The `apps/lbrnth-android` gate last passed in the earlier 2026-12-03 round above.

## 2026-12-03 (feat/labyrinth-8h-claude-build): round check after the store-rules pass, no code change
- Sync: branch matches origin/feat/labyrinth-8h-claude-build (c33fdae1) at the start of this round.
- Verified: `packages/lbrnth` `pnpm typecheck` clean (exit 0); `pnpm test` 168/168 pass (exit 0).
- STORE-LAUNCH-RULES: section 0 (Cognito) is already done in code, per the earlier rounds. Sections 1-4 are present for LABYRINTH:
  Cumulus ID sign-in with the provider hint (`packages/cid/src/product-idp.ts`), the in-app Delete account control and `/account/delete`
  (`apps/spectre/src/server/app.ts`, `docs/play-data-safety.md`), targetSdk 35 and compileSdk 35 in `apps/lbrnth-android`. LABYRINTH has no
  iOS target, so no `PrivacyInfo.xcprivacy` is needed here.
- Still blocked on William (see `_WILLIAM-6H-QUEUE.md`): the git wire-format decision (sha256-only repos, or SHA-1 git object ids alongside
  the SHA-256 content ids). Until it is answered, `git clone` and `git push` still answer 501, so pack upload and receive are not started.
- Also open: production AdMob IDs (Google TEST ids in use), the real Labyrinth https host, the real HRVST endpoint, the HRVST consent
  gate for store builds (STORE-LAUNCH-RULES section 5), and the live ID server redeploy.
- No code changed this round. The `apps/lbrnth-android` gate last passed in the earlier 2026-12-03 round; it was not re-run because no
  Android file changed.

## 2026-12-03 (feat/labyrinth-8h-claude-build): pull requests (priority 3, service layer)
- New in `src/service.ts` and `src/model.ts`: pull requests stored per repository (`pulls`, `pullNumber`). Open (writers),
  list and read (readers), review (writers; approving your own PR is refused), ready, close, and merge.
- Merge methods: `merge` (fast-forward or merge commit), `squash` (one commit on base, no second parent), `rebase`
  (fast-forward only; refused when the head does not contain the base). A protected base needs one approval; drafts
  cannot merge; a request-changes review by any reviewer blocks the merge. Conflicts write nothing and keep the PR open.
- The merge body moved into `#mergeIn`, shared by `merge` and PR merges, so each PR action is one audited write.
- Tests: `src/pulls.test.ts` (10 tests: open rules, reader refused, cross-org refused, approvals, protected base,
  squash tree, rebase refusal, draft and closed states).
- Not yet: HTTP command and client wiring, CODEOWNERS, required status checks, inline review comments, and the web UI.
- Verified: `packages/lbrnth` typecheck clean; `pnpm test` 186/186.

## 2026-12-03 (feat/labyrinth-8h-claude-build): issues (priority 4, service layer)
- New `src/issues.ts`: pure helpers for closing keywords (`fixes|closes|resolves #N`), `#N` mentions, and validation of titles, bodies, label names and colors, label sets, assignees and milestones.
- `src/model.ts`: `Issue`, `IssueComment`, `Label`, `Milestone`. Issues share the repository's pull request number sequence (`pullNumber`).
- `src/service.ts`: open, list, read (with mentions), comment, edit, close, reopen, labels (list, create, delete), issue label and assignee sets, milestones (list, create, set on an issue).
  Readers can open and comment. Writers set labels, assignees and milestones. An author or a writer edits, closes and reopens. Assignees must be organization members.
- Merging a pull request closes the open issues of the same repository that its title or body names with a closing keyword. Other repositories are never affected.
- Tests: `src/issues.test.ts` (12 tests: parsing, reader and writer rules, cross-organization refusal, label and milestone rules, merge closing scope).
- Not yet: HTTP command and client wiring, issue templates, projects, discussions, wiki, and the web UI.
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 198/198 pass.

## 2026-12-03 (feat/labyrinth-8h-claude-build): repository stars, watchers and same-organization forks (priority 2, service layer)
- `src/model.ts`: `Repository` gains `stars`, `watchers` (client ids) and `forkOf` (source repository id, same organization).
- `src/service.ts`:
  - `forkRepository` (writers, same organization only): copies commits, objects, branches and tags. It does not copy pull
    requests, issues, labels, milestones, stars, watchers or branch protection. The fork starts private. Cross-organization
    forks are refused by design, so one client's data is never copied into another client's namespace.
  - `setStar` and `setWatch` (any member who can read): idempotent, audited, with counts shown in repository summaries.
  - Repository summaries now include `forkOf`, `starCount` and `watcherCount`.
- Tests: `src/forks.test.ts` (6 tests: fork contents and source, fork isolation from stars and protection, writer and
  outsider refusals, name and source checks, star and watch idempotence, tenant isolation, reload from storage).
- Not yet: HTTP command and client wiring for fork, star and watch; the web UI controls.
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 205/205 pass (exit 0).

## 2026-12-03 (feat/labyrinth-8h-claude-build): HTTP command wiring for pulls, issues, forks, stars and watches (priorities 2-4)
- `src/auth.ts`: `forSession` now exposes fork, star, watch, every pull request action (open, list, read, review, ready, close, merge),
  every issue action (open, list, read, comment, edit, close, reopen), labels and milestones. Each call still runs under the live CID session.
- `src/http.ts`: new `labyrinthCommand` actions: `fork`, `star`, `watch`, `open-pull`, `pulls`, `pull`, `review-pull`, `ready-pull`,
  `close-pull`, `merge-pull`, `open-issue`, `issues`, `issue`, `comment-issue`, `edit-issue`, `close-issue`, `reopen-issue`, `labels`,
  `create-label`, `delete-label`, `issue-labels`, `issue-assignees`, `milestones`, `create-milestone`, `issue-milestone`.
  Numbers, states, review states, merge methods, close reasons and string lists are validated before they reach the service.
- Tests: `src/collaboration-http.test.ts` (5 tests): PR flow through HTTP, issue flow with labels and milestones, fork/star/watch
  idempotence, identity-claim and malformed-input refusals, and cross-organization refusal for every new action.
- Not yet: the REST paths and the client SDK wrappers (`packages/lbrnth-client`), CODEOWNERS, required checks, inline review comments, and the web UI.
- Verified: `packages/lbrnth` `pnpm typecheck` clean (exit 0); `pnpm test` 210/210 pass (exit 0).
- No Android target changed this round, so the Android gate was not re-run.

## 2026-12-03 (feat/labyrinth-8h-claude-build): typed client wrappers for collaboration commands (priorities 2-4)
- `packages/lbrnth-client/src/client.ts`: typed commands and methods for forks, stars, watches, every pull request action
  (open, list, read, review, ready, close, merge with `expectedHead`), every issue action (open, list, read, comment, edit,
  close, reopen), labels, milestones, and issue label, assignee and milestone sets. Each sends the exact action the HTTP
  layer validates, with the product and the CID bearer.
- Tests: `packages/lbrnth-client/src/client.test.ts` checks the wire body of each new method (8/8 pass).
- Not yet: REST paths, CODEOWNERS, required status checks, inline review comments, Projects, Discussions, Wiki, and the web UI.
- Verified: `packages/lbrnth-client` typecheck clean (exit 0); `pnpm test` 8/8 pass (exit 0).
- No Android target changed this round, so the Android gate was not re-run.

## 2026-12-03 (feat/labyrinth-8h-claude-build): CODEOWNERS (priority 3, service layer)
- New `src/codeowners.ts`: GitHub-style CODEOWNERS parsing (last matching line wins, anchored and any-depth patterns, `*`, `?`, `**`,
  directory patterns, comments; negations skipped). Malformed owners or an oversized file are refused, never silently dropped.
- Owners are Labyrinth client ids (`@<cid>`). Team and email owners never match a client id, so their paths stay blocked
  until the file names a client id. This keeps the gate closed by default.
- `src/service.ts`: the owners file is read from the base branch, so a pull request cannot change its own owners. Files are read at
  the repository root (`CODEOWNERS`, `docs/CODEOWNERS`) and in `products/<product>/` namespaces, which HTTP writes use. Changed paths
  are diffed against the merge base. `mergePullRequest` refuses a merge while a changed owned path lacks an approval from one of its owners.
  New read: `pullCodeOwners` (readers). HTTP action: `pull-codeowners`.
- Not supported yet: `.github/CODEOWNERS` and `.labyrinth/CODEOWNERS`. The commit path rule (`validName`) requires each segment to start with a letter or
  digit, so dot-directories cannot be stored. Allowing dot segments is a platform-wide path-security decision (it would also admit `.git`). Needs William or the CTO to decide.
- Tests: `src/codeowners.test.ts` (7), `src/codeowners-merge.test.ts` (5), one HTTP test in `src/collaboration-http.test.ts`.
- Not yet: client SDK wrapper for `pull-codeowners`, required status checks, inline review comments, and the web UI.
- Verified: `packages/lbrnth` `pnpm typecheck` clean (exit 0); `pnpm test` 223/223 pass (exit 0).
- No Android target changed this round, so the Android gate was not re-run.

## 2026-12-03 (feat/labyrinth-8h-claude-build): client SDK wrapper for CODEOWNERS reports (priority 3)
- `packages/lbrnth-client/src/client.ts`: `pullRequestCodeOwners(repo, number)` sends `pull-codeowners` (the owners file, changed paths and owned paths still missing an approval). `CodeOwnerGap` type added.
- Tests: `packages/lbrnth-client/src/client.test.ts` now also checks the wire body of star, watch and pull-codeowners (8/8 pass).
- Verified: `packages/lbrnth-client` `pnpm typecheck` clean (exit 0); `pnpm test` 8/8 pass (exit 0). `packages/lbrnth` typecheck clean and tests passed at the start of this round.
- No Android target changed this round, so the Android gate was not re-run.

## 2026-12-03 (feat/labyrinth-8h-claude-build): inline review comments on pull requests (priority 3)
- `src/model.ts`: `PullComment` (id per pull request, client id, file path, line, body, resolved). `PullRequest.comments` is optional, so stored pull requests without comments still load.
- `src/service.ts`: `commentOnPullRequest` (readers, like issue comments; open pull requests only). The file must exist at the head branch tip, the line is 1 to 1,000,000, the body is 1 to 65,536 characters, and the path passes the platform path rule. `resolvePullComment` lets the comment's author or a writer resolve or reopen it.
- HTTP: `comment-pull`, `resolve-pull-comment`. Client: `commentOnPullRequest`, `resolvePullComment`. Product HTTP writes live under `products/<product>/`, so a comment path must be the full repository path (for example `products/veil/a.txt`).
- Tests: `src/pull-comments.test.ts` (5 tests: placement and numbering, head-file rule, validation, closed PR, cross-org isolation, resolve rules) and `src/collaboration-comments-http.test.ts` (1 HTTP flow test).
- Not yet: comment threads and replies, comments in the web UI, and required resolution before merge.
- Verified: `packages/lbrnth` typecheck clean; `pnpm test` 230/230 pass. `packages/lbrnth-client` typecheck clean, 8/8 pass. `apps/lbrnth-host` typecheck clean, 10/10 pass. No Android target changed, so the Android gate was not re-run.

## 2026-12-03 (feat/labyrinth-8h-claude-build): replies in inline comment threads (priority 3)
- `src/model.ts`: `PullCommentReply` (numbered per comment, never edited or deleted). `PullComment.replies` is optional, so stored comments still load.
- `src/service.ts`: `replyToPullComment` (readers, open pull requests only). Replying does not change the resolved state. The body follows the comment length rule (1 to 65,536 characters).
- HTTP: `reply-pull-comment`. Client: `replyToPullComment` in `packages/lbrnth-client`, with a wire-body test.
- Verified: `packages/lbrnth` `pnpm typecheck` clean; `pnpm test` 234/234 pass. `packages/lbrnth-client` typecheck clean, 9/9 pass.
- No Android target changed this round, so the Android gate was not re-run.
- Still open: Git smart-HTTP pack transfer (still 501), public anonymous reads, Projects, Discussions, Wiki, and the web UI for comments and replies.

## 2026-12-04 (feat/labyrinth-8h-claude-build): repository wikis (priority 4, service layer)
- `src/model.ts`: `WikiPage` (slug, title, body, revision, updatedBy, history) and `WikiRevision`. `Repository.wiki` is optional, so stored repositories without pages still load.
- New `src/wiki.ts`: pure rules. Slugs are lowercase letters, digits and single hyphens (never a path, so `Home` and `home` cannot both exist). Titles are one line up to 128 characters. Bodies are up to 256 KiB with no NUL. Revision history is capped at 200 (the current revision is always kept). `slugForTitle` derives a default slug.
- `src/service.ts`: `wikiPages` and `wikiPage` (readers), `saveWikiPage` and `deleteWikiPage` (writers). A save with `expectedRevision` is refused when someone else saved in between. Saving the same title and body adds no revision. Pages are capped at 500 per repository.
- Tests: `src/wiki.test.ts` (11 tests: slug and title rules, history cap, create and edit with revisions, stale-revision refusal, reader and outsider refusals, cross-organization isolation, delete, reload from storage).
- Not yet: HTTP command and client wiring for wiki actions, the Wiki tab in the web UI, and page links from the repository home.
- Verified: `packages/lbrnth` `pnpm typecheck` clean (exit 0); `node --test src/*.test.ts` 245/245 pass. No Android target changed, so the Android gate was not re-run.

## 2026-12-04 (feat/labyrinth-8h-claude-build): wiki HTTP commands and client wrappers (priority 4)
- `src/http.ts` and `src/auth.ts`: `wiki-pages`, `wiki-page`, `save-wiki-page` (with optional `expectedRevision`), `delete-wiki-page`. Inputs are validated before the service.
- `packages/lbrnth-client/src/client.ts`: `wikiPages`, `wikiPage`, `saveWikiPage`, `deleteWikiPage` and the `WikiPage` types.
- Tests: `src/wiki-http.test.ts` (3: create/edit/conflict/delete, malformed input, cross-organization refusal); client wire-body test (10/10 in lbrnth-client).
- Verified: `packages/lbrnth` typecheck clean; `pnpm test` 248/248 pass (exit 0). `packages/lbrnth-client` typecheck clean, 10/10 pass.
- Not yet: the Wiki tab in the web UI, page links from the repository home, Projects, Discussions, git smart-HTTP pack transfer (still 501).
- No Android target changed, so the Android gate was not re-run.
