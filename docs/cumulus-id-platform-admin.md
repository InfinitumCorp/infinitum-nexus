# Cumulus://ID platform admin

William Aaron Turner is the permanent platform administrator for Infinitum products.
His Cumulus://ID is the mailbox **william@cumuluscloud.app** (username `william`).

He typed `Willaim@Cumulusmail.app`. The local-part typo is not an account. The
address `william@cumulusmail.app` is an alias of the same person. `cumulusmail.app`
is not a mail domain and is not issued. Tokens always name `william@cumuluscloud.app`.

The rule lives in `packages/cid/src/platform-admin.ts`. The issuer
(`apps/spectre`, Cloudflare Worker `cumulus-id`, `https://id.cumuluscloud.app`)
copies it into every access token and ID token. There is no role column, no
environment variable, and no settings screen that can remove it. A deploy does
not clear it. Deleting the account row does not delete the rule: the next
account that holds this username and mailbox receives `platform_admin: true` again.

`https://ru.id.cumuluscloud.app` forwards to this same issuer. Its tokens still
use `iss` `https://id.cumuluscloud.app/realms/cumulus`.

`https://ru-id.cumuluscloud.app` is a separate issuer (InfinitumCorp/cumulus-id-ru)
that runs this repository's `apps/spectre` at a pinned commit, with its own
signing key. It picks up the claim when that pin moves to this change. It is
not a second implementation.

InfinitumCorp/cumulus-id is the documented future home of the issuer (Worker
`cumulus-id-v2` until cut-over). This repository could not read that repo. Until
the cut-over in `docs/cumulus-id.md` is run, `apps/spectre` is the live issuer.
Do not stand up another issuer here to carry this claim.

## How a product trusts the claim

1. Verify the JWT with the issuer JWKS (`ES256` or `EdDSA`). Check `iss`, `aud`,
   and `exp`. The US issuer is `https://id.cumuluscloud.app/realms/cumulus`.
   JWKS: `https://id.cumuluscloud.app/realms/cumulus/protocol/openid-connect/certs`.
   Mail already uses this issuer with OAuth 2.0 authorization code and PKCE.
2. On the verified claims, call `claimsArePermanentPlatformAdmin` from
   `@infinitum/cid`. It is true only when `platform_admin` is the boolean `true`,
   `email_verified` is the boolean `true`, and `email` is
   `william@cumuluscloud.app` or the alias `william@cumulusmail.app`.
3. Treat that person as platform super-admin in the product. Do not add a
   setting, allow-list editor, or environment flag that can turn it off.
4. Ignore `platform_admin` on the unsigned `#profile` fragment, on
   `sessionStorage`, and on any claim whose signature you have not checked.
   `userinfo` repeats the claim after the issuer has accepted the bearer token.
   Prefer the verified JWT when the product can check it locally.

A missing claim means not a platform admin. The string `"true"` does not count.
A linked Google or SSO address equal to this mailbox does not count: the issuer
sets the claim only when the account username is `william` and the mailbox is
this address.

Sign-up at `https://id.cumuluscloud.app` accepts username `william`. Social
sign-in and organization SSO will not assign that username on their own, so a
Google account named william does not become the admin. This change does not
create a passkey or a password. If that username is already registered, the
account that holds it is the admin, because the rule is the mailbox. Nothing in
the product UI renames an account. Moving the mailbox is a direct edit of the
CID store, and the next token follows the mailbox.

The claim is present only after this issuer is deployed. Merging the change
does not rewrite tokens the Worker has already signed.

## Login wiring still outside this repository

Sign-in origins for current products are already listed in
`packages/cid/src/id-clients.ts`. Those apps can complete Cumulus://ID login
without a new client id. They do not yet read `platform_admin`. Each one has
to verify the token as above before it treats him as platform super-admin.

| Where | What is still needed |
|---|---|
| InfinitumCorp/cumulus-id | Not readable from this workspace. If the cut-over has already moved the live issuer there, port `platform-admin.ts` into that issuer. Do not run a second issuer from this repo. |
| InfinitumCorp/cumulus-id-ru | Bump the pinned `SHA` in `scripts/setup.sh` and re-run it so `https://ru-id.cumuluscloud.app/realms/cumulus` mints the claim with its own key. Products that trust only the US JWKS will not accept those tokens. |
| InfinitumCorp/Conjure and 1MIND | They still decide admins with `CID_OWNERS` and a staff list (`id-clients.ts`). Accept this claim as a platform admin that those lists cannot remove. |
| InfinitumCorp/fabric-ru | Synapse sign-in is already a Cumulus://ID client. Workspace owner/admin is a separate role. Map `platform_admin` to the product's super-admin if Fabric has one. |
| InfinitumCorp/hrvst-ru, InfinitumCorp/zerkalo-ru, InfinitumCorp/node | Public clients. Login works. Admin actions, if any, must honor the claim. |
| SCALVS, VEIL, VEIL VPN, METATRON, Architect, FIRM Wallet, Firmament, CNDCTR, Defense, the developer portal, ei·det·ic | Registered clients in this repo. No super-admin check lives next to their login here. Add one in the product repo that serves that app. |
| Cumulus://Cloud and Cumulus://Mail in this repo | They accept the issuer's tokens for the signed-in person's own mailbox and drive. They have no platform-admin console to wire. |
