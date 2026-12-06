# Open-branch audit (2026-12-06)

After `main` was fast-forwarded to the 512-bit encryption work (`dde3d40`), six
remote branches were still open. All were measured against `main` and every one is
superseded: the work they carry is already in `main`, or `main` carries a newer
version of it. None needs merging.

| Branch | Unique commits | Verdict |
| --- | --- | --- |
| `cursor/firmament-root-domain-e89b` | 0 | empty against `main` |
| `cursor/veil-release-main-ea5d` | 0 | empty against `main` |
| `cursor/firm-root-domain-e89b` | `Add FIRM_ROOT_DOMAIN` | already in `main`: `packages/firm/src/domain.ts` is byte-identical |
| `cursor/fabric-root-domain-e89b` | `Add FABRIC_ROOT_DOMAIN` | already in `main`, including its default test; the rest of the diff is the branch's older root files |
| `fix/veil-search-paging-main` | VEIL search fix | already in `main`: `search.js` is identical, and `main`'s `sw.js` is cache `v22` against the branch's older `v21` |
| `cursor/cumuluscloud-domain-c56d` | canonical Cumulus domain, Keycloak realm | already in `main`: `packages/cid/src/domain.ts` exists and `domains.ts` documents `CUMULUS_KEYCLOAK_REALM` and the realm issuer; the branch is older and lacks `PRODUCT_HOST_DEFAULTS` |

## Why not merge them anyway

The branches predate a large rebuild of the tree. A plain merge reports hundreds of
changes because it also wants to *restore* their older root files (`.github/`,
`.gitattributes`, `.dockerignore` and so on) over the current ones. Merging would
therefore be a regression risk for no gain, so they are left as history.

## Deleting them

Safe to delete remotely. Keeping them costs nothing; remove with
`git push origin --delete <branch>` once nobody is following them.
