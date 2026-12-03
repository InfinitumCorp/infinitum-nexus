# LABYRINTH (*LBRNTH) release notes

## Unreleased (branch feat/labyrinth-platform-8h, 3 Dec 2026)

### Added
- Tenant-scoped storage with `lbrnth-enc-v2` at-rest envelope: 512-bit key material, AES-256-GCM then ChaCha20-Poly1305
  cascade, HKDF-SHA-512 sub-keys. v1 snapshots still load and are rewritten as v2 on save.
- Package registry policy (npm scope per organization, generic names, immutable versions, `sha512-` integrity).
- CI workflow discovery for `.labyrinth/workflows` and `.github/workflows`, `runs-on` resolution, required-check rollup.
- Webhook delivery policy: public HTTPS only, signed with the organization's secret, bounded retries.
- Secret-scan push gate on every commit; dependency alerts from `package-lock.json` plus a supplied advisory list.
  The `dependency-alerts` route reports them per commit; with no advisory list it says `advisorySource: "none"` and never
  reports a clean result. Advisories are validated when the service starts and are never fetched by Labyrinth.
- Signed-commit verification (Ed25519, per-author key registry).
- Code-scanning SARIF 2.1.0 intake with strict path safety.
- Webhook administration per organization: create (returns the 256-bit signing secret once), list (never includes it), delete.
  Public HTTPS endpoints only, known events only, at most 20 per organization, administrators only (`webhook-admin.ts`).
  Push, commit status and repository create/delete events queue signed deliveries with retries (`webhook-runner.ts`).

### Changed
- Sign-in is Cumulus ID only. Amazon Cognito sign-in was removed (no provider, no `COGNITO_*` setting, no Amplify dependency).

### Not yet shipped
- Git smart-HTTP, the web app, pull requests, issues, the Actions runner, the packages HTTP routes, Pages, organizations
  UI, the webhook admin API, and a PR status check that reads code-scanning and commit statuses. See PROGRESS.md "Ship checklist".

### Security notes
- Every command route authenticates the Cumulus ID session before reading the body. Cookie tokens never override an explicit
  invalid Authorization header.
- Errors returned to clients are generic for 5xx responses.
