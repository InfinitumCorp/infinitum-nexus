# Labyrinth workspace build

Labyrinth *LBRNTH™ is Infinitum's own GitHub: a code-hosting platform for Infinitum
and its client organizations (direction set by William, 3 Dec 2026). Today it has a
runnable repository workspace at `/labyrinth` in both +SPCTR and Cumulus://Mail. It uses
the host's real Cumulus://ID cookie and private organization storage, with no app-local
login. Repositories are private by default. Per-repository visibility (private, internal,
public) and the remaining GitHub-parity features are planned; PROGRESS.md lists what is
done and what is not. Open the workspace from either product's navigation after signing in.

Git smart-HTTP is partly in place: `GET /git/<org>/<repo>.git/info/refs` returns the
ref advertisement behind the organization and scope checks. Pack upload and download
(`git clone`, `git push`) are not implemented yet and answer 501.

## Delivered

- Create and browse private repositories; select a product namespace, branch and
  retained version; read, edit, commit, delete and download artifacts.
- Import text and binary files up to 1 MiB through the browser. Binary artifacts
  remain bytes, never executable previews. Larger server-SDK limits are unchanged;
  HTTP requests remain capped at 2 MiB including JSON/base64 overhead.
- Delete a branch (not `main`) from the same panel; versions and tags are kept.
- Merge one branch into another from the Branches & tags panel (see Branch merges below).
- Create branches from a selected version and immutable tags. Browse paginated
  version history and file-level hash diffs. Every write compares the expected
  branch head; a conflict preserves the browser's editor text.
- Explicit permission grants and entitled-organization provisioning, with reader,
  writer, admin and owner membership management. CID directory membership,
  live plan/scopes/session checks and last-owner protection remain authoritative.
- Admin audit browsing in bounded pages. "Compare selected version to its parent" shows line changes for text files. The audit stays hash-chained and
  encrypted; it is not an externally anchored ledger.
- Authenticated HTTP/client operations for session information, branches, tags,
  membership, audit, file deletion, binary transport and atomic multi-file commits.
- Offline verify, encrypted backup and key rotation commands. They acquire the
  writer lock, validate integrity, publish a new file without overwriting an existing
  destination, and keep the original snapshot intact.

The browser uses same-origin, no-store requests. It stores no credential in
localStorage, URLs or public configuration, renders repository text through DOM text
nodes/textarea, and clears cached private panels on a changed CID organization.
The shell and its assets carry noindex, no-store, frame denial and a strict CSP.
No motion is used. Desktop and 390px mobile layouts are supported.

## Persistent service

A deployable non-root image, Compose service, health check and automated restart
test are in [deploy/labyrinth](../deploy/labyrinth/README.md). The workspace now
lets a directly signed-in CID create its own first organization; this persists
through the host and never creates an entitlement. The organization id is shown
so an operator can approve the client plan.

## Run

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm security:labyrinth
pnpm pack:labyrinth
```

Configure the existing host as described in [run/deploy](LBRNTH-RUN-DEPLOY.md):
use a secret-manager supplied `LBRNTH_MASTER_KEY`, an explicit
`LBRNTH_ENTITLED_ORGS` and durable private host storage. Then start either:

```sh
# +SPCTR (default port 3000)
node --experimental-strip-types apps/spectre/src/server/main.ts
# Cumulus Mail (default port 3010)
node --experimental-strip-types apps/cumulus-mail/src/server.ts
```

Visit `/labyrinth` on that host. Existing Cumulus://ID sign-in is required. A user without an organization can
create their first organization under First-time organization setup. In “First-time organization setup,”
choose the scopes to grant. An entitled CID organization admin can provision the
workspace. Permission consent does not purchase or activate a plan. When storage
is unconfigured the API returns 503, and a missing/expired CID session returns 401.

## HTTP/client additions

All commands are `POST /api/labyrinth`, with JSON, `x-labyrinth: 1`, a canonical
`product` and either the host's CID cookie or an explicit CID/repository bearer.
No requested CID, organization or role claim can replace authentication.

The browser-safe `createLabyrinthClient(product, options)` additionally exposes:

| Method | Behavior |
|---|---|
| `session()` | Current verified CID, organization (null before onboarding), consent scopes and delegated flag; no credential bytes |
| `createBranch(repo, name, from)` | Fork at a retained commit or start empty with null |
| `createTag(repo, name, commit)` | Immutable reference |
| `setBranchProtection(repo, name, protect)` | Administrators (`repo:admin`): a protected branch refuses direct commits (`forbidden`) and deletion; merges still apply. HTTP `protect-branch`; listed as `protectedBranches` |
| `deleteBranch(repo, name, expectedHead)` | Delete a branch name (`repo:write`; never `main`; `expectedHead` must be the current head, else `conflict`). Commits and tags stay; HTTP action `delete-branch` |
| `merge(repo, source, target, expectedHead, message?)` | Merge branch `source` into `target`; returns `up-to-date`, `fast-forward`, `merged` (new two-parent commit) or `conflict` (paths, nothing written) |
| `revert(repo, { branch, commit, expectedHead, message? })` | Undo one earlier non-merge commit on a branch with a new commit (`reverted`) or list `conflict` paths and write nothing. Needs `repo:write`; protected branches refuse it. HTTP `revert` |
| `rename(repo, from, to, expectedHead, message?, branch?)` | Move one artifact, or every artifact under a folder, to a new path in one commit (max 1000 paths; contents are not rewritten). Refused when the destination, anything under it, or a file in its way exists, when a folder would move into itself, and on protected branches. Needs `repo:write`. HTTP `rename` |
| `restore(repo, commit, path, expectedHead, message?, branch?)` | Bring one artifact, or every artifact under a folder, back to its content in an earlier version as a new commit; paths that version lacked are removed. Refused when nothing would change, the path is in neither version, the commit is unknown, the head is stale (`conflict`) or the branch is protected. Needs `repo:write`. HTTP `restore` |
| `archive(repo, commit, folder)` | Every file under a folder of one version (for example `products/<product>`) as an uncompressed, deterministic ZIP with names relative to the folder; content hashes are verified first. At most 5000 files and 16 MiB (`capacity`); an empty folder is `not_found`. Needs `repo:read`. HTTP `archive` returns `{ files, bytes, content (base64), encoding }`; the workspace page offers it as "Download this version as a .zip" |
| `compare(repo, base, head)` | Read-only branch comparison (`repo:read`): versions only `head` has (`ahead`, newest first, max 200, `aheadTotal`, `truncated`), how many only `base` has (`behind`) and their nearest common version (`mergeBase`). HTTP `compare` |
| `renameBranch(repo, name, to, expectedHead)` | Rename a branch (`repo:write`; never `main`; the new name must be free; protected branches must be unprotected first; `expectedHead` must be the current head, else `conflict`). Commits and tags stay. HTTP `rename-branch` |
| `renameRepository(repo, name)` | Administrators (`repo:admin`): rename a repository; the new name must be free (`conflict`) and valid. Ids, versions and tags are unchanged. HTTP `rename-repository`; "Repository settings" panel on the workspace page. |
| `deleteRepository(repo, confirmName)` | Administrators (`repo:admin`): permanently delete a repository with all its versions, branches, tags and stored objects. `confirmName` must equal the current name (`conflict` otherwise). The audit log keeps a `repository.delete` entry. HTTP `delete-repository`; the page asks for the name to be typed. |
| `members()`, `setMember(cid, roleOrNull)` | Existing-org repository roles; null revokes |
| `audit(after?, limit?)` | Sequence-based pages; max 1000, default page size 100 when paging is requested |
| `remove(repo, path, expectedHead, message?, branch?)` | Namespaced deletion in a new commit |
| `saveArtifact(repo, path, artifact, expectedHead, message?, branch?)` | `{content, encoding: "utf-8" | "base64"}` |
| `loadArtifact(repo, commit, path)` | Canonical base64, preserving binary bytes |
| `commit(repo, changes, expectedHead, message, branch?)` | Atomic batch; values are text, encoded artifacts, or null deletions |
| `diff(repo, from, to, patch?)` | Changed paths with old/new hashes; with `patch: true`, each text file also carries a unified line patch (3 lines of context), `null` for binary, oversized or very different files or after 1 MiB of patch text |
| `history(repo, branch?, limit?, before?)` | `before` must be a commit on that branch; returns its ancestors, excluding the cursor |

Existing `save`, `load`, `history`, `diff`, consent and delegated credentials remain
compatible. Existing unpaged `audit()` is retained for server/SDK compatibility;
new browser requests explicitly use bounded pages. Product batch paths are prefixed
by the server, and traversal or malformed content rejects the whole transaction.

## Branch merges

`POST /api/labyrinth` with `{ action: "merge", repo, source, target, expectedHead, message? }` (SDK:
`Labyrinth.merge`, session handle `merge`, browser client `merge`). It needs `repo:write`.

- `expectedHead` must equal the target branch head, as for commits; a stale head returns 409.
- Target already contains source: `up-to-date`, nothing changes. Target is an ancestor of source (or empty):
  `fast-forward`, the target ref moves and no commit is created.
- Otherwise the merge is file by file against the nearest common ancestor (an empty tree for unrelated
  histories). A path changed on one side takes that side; changed identically on both is kept.
- A UTF-8 text file both sides edited is merged line by line (diff3 over Myers diffs) when no region was
  changed on both sides; such paths are listed in `textMerged`. Line terminators are kept byte for byte.
  Text merging is skipped (the path conflicts) for content with NUL bytes or invalid UTF-8, files over 1 MiB
  or 20,000 lines, and rewrites of more than 2,000 lines per side (`src/textmerge.ts`).
- Anything else changed differently on both sides (overlapping lines, binary edits, edit vs delete, two
  different additions) is a conflict. Conflicts return `{ status: "conflict", conflicts: [paths] }` and write
  nothing, so the client resolves them with an ordinary commit and merges again.
- Binary artifacts are never line-merged and stay byte-exact.
- A merge commit stores the source head as `merged` (its second parent). The commit hash includes `merged` only
  when present, so every existing commit id and snapshot still verifies. Integrity checks require the merged
  parent to exist earlier in the snapshot. `history` follows first parents.
- The workspace page lists the other branches under Branches & tags and merges the chosen one into the selected
  branch. A conflict is shown as a notice naming the files.

## Offline operations

Stop the host before maintenance. Supply the current key through the environment;
keys are never command-line arguments or printed in the command output.

```sh
pnpm labyrinth:maintain verify /private/labyrinth.json
pnpm labyrinth:maintain backup /private/labyrinth.json /private/backups/new-backup.json
# Also supply a distinct LBRNTH_NEXT_MASTER_KEY from your secret manager:
pnpm labyrinth:maintain rotate /private/labyrinth.json /private/labyrinth-next.json
```

The destination must be new. Verification checks object/commit hashes, references,
audit and capacity. A stale writer lock, wrong key or corrupted snapshot fails
closed. For rotation, keep a backup and the old key, configure the new key and new
snapshot path on the stopped host, then start exactly one writer and verify reads.
Rollback uses the original key and original snapshot; do not overwrite either.
A `.lock` left by a crash requires operator inspection, never automatic removal.

## Mobile ads (Google AdMob)

Labyrinth has no native Android or iOS app of its own. On phones the `/labyrinth` workspace runs inside an
Infinitum host app. The page asks that host for ads through the **Infinitum ads bridge**; a plain browser or a
Chrome Custom Tab has no bridge, so the page requests nothing and never draws an ad slot. The page layout is
unchanged: the host app places the banner natively.

| Platform | Bridge the host injects | Message |
|---|---|---|
| Android (WebView) | `addJavascriptInterface(obj, "InfinitumAds")` with `@JavascriptInterface void postMessage(String json)` | JSON string |
| iOS (WKWebView) | `userContentController.add(handler, name: "infinitumAds")` | object |

Consent first: the page posts `{ type: "consent-request" }`, the host runs Google UMP (and ATT on iOS) and calls
`window.infinitumAdsConsent({ canRequestAds, nonPersonalized, privacyOptionsRequired })`; no ad is requested before
`canRequestAds: true` (see docs/LBRNTH-STORE.md). Messages: `{ app: "lbrnth", appId, test, nonPersonalized, type: "banner", unit }` once the workspace is connected and consent allows,
`{ ..., type: "banner-hide" }` when the Cumulus://ID session ends, and `{ ..., type: "interstitial", unit }`
after every 5th saved commit, at most once per 10 minutes (never mid-edit).

**IDs are Google TEST ids.** No LABYRINTH AdMob app or units exist in this repository, so `src/ads.ts`
(`LABYRINTH_ADMOB`) and `public/app.js` use Google's public test ids, marked `test: true`:

| | TEST id |
|---|---|
| App ID | `ca-app-pub-3940256099942544~3347511713` |
| Banner | `ca-app-pub-3940256099942544/6300978111` |
| Interstitial | `ca-app-pub-3940256099942544/1033173712` |

Before a release, create the LABYRINTH app and units in Infinitum's AdMob account and replace the ids in both
files (`src/ads.test.ts` fails if they drift apart, and `checkAdMobIds` refuses units from another publisher).
Do not reuse Cumulus Mail's, VEIL's or the VEIL browser's units. A host app must also run Google's UMP consent
flow before it loads an ad. Today's Infinitum Android hosts (+SPCTR, Cumulus Mail) open the web app in a Chrome
Custom Tab, which cannot carry a bridge, so no ad shows there until a host uses a WebView with the bridge.

## HRVST usage collection

The page embeds HRVST's own collector, `public/hrvst-usage.js` (copied unchanged from HRVST's
`src/collector/hrvst-usage.js`), as app **`lbrnth`**. It sends `POST <endpoint>/events` with the person's
Cumulus://ID token (`window.CumulusID.token()`, or the host's `cumulus-id:<product>` session entry).

- Sent: `app.open` (`platform`: web, android or ios; `product`) and `do.<action>` for each workspace request
  (`product`, `ok`, `status`). Never repository names or ids, paths, commit messages, file content, member
  CIDs, organization names or credentials (`src/page-hooks.test.ts` checks this).
- Endpoint: `HRVST_USAGE_ENDPOINT=https://<hrvst host>/v1/usage`, or `serveNodeLabyrinthUI(req, res, product,
  { hrvstUsageEndpoint })`. When set, the page gets a `hrvst-usage-endpoint` meta tag and the CSP `connect-src`
  adds that one origin. The HRVST server must list the host's origin in `HRVST_USAGE_ORIGINS`.
- No HRVST host is configured in this repository, so by default nothing is sent and the CSP stays `'self'`.
  A malformed value turns collection off with a warning; the workspace keeps working.
- People see, export and erase their usage in HRVST (`GET /v1/me/export`, `POST /v1/me/erase`).

## Validation

Local verification passed 509 workspace tests, full typecheck and the dependency/
license/secrets scan on Node 24.22.1 and pnpm 10.28.0. The packaged service also
passed its real Node 22.23.4 container test, including restart persistence, offline
backup/integrity and binary restore after key rotation. CI retains its pinned Node
22.23.4 configuration. Full workspace tests and typecheck, dependency/license/secrets
checks and package generation are required before the PR is ready.

Chromium/Playwright checked the actual +SPCTR host with a passkey-created CID
session and encrypted storage: read/edit/commit, exact binary import/download,
branch/tag, diff, members, audit, anonymous denial, no page errors and no page
horizontal overflow at 390px. HTTP regression tests cover stale writes, immutable
tags, last-owner safety, cross-org assignment denial, malformed bearer refusal,
atomic text/binary batches, traversal rollback and bounded history/audit paging.
Maintenance tests cover backup restore, source preservation, wrong/new keys,
permissions, overwrite refusal, writer locks and tampered snapshots.

## Production boundary

This is a source build and local verification, not a production activation. Hosting
credentials, a real billing authority and organization allowlist were not supplied.
The existing encrypted file adapter still requires one long-lived writer with
persistent disk. It is not suitable for ephemeral serverless disks; use the
Postgres-backed hosted service in [LBRNTH-HOSTED.md](LBRNTH-HOSTED.md). Live billing/KMS, Git wire protocol, interactive conflict resolution, firmware sync
and new implementations for registry-only products remain separate work. No
production domains, DNS, package registry or unrelated product code is changed.
