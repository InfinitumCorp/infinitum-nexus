# CUMULUS://OPID — MIL product sign-in

OPID is the sign-in framework for MIL products (the ODIN°™ editions). It is not a second account
system: it reads the same Cumulus://ID account and adds the things a defense deployment needs before
a pass is issued.

Source: `packages/cid/src/opid.ts`, client `opid` in `packages/cid/src/id-clients.ts`,
tests in `packages/cid/src/opid.test.ts`.

## Why it exists

The consumer sign-in answers "is this the right person". A MIL deployment also has to answer "does
this person still belong here, and is this still an allowed machine". OPID asks both, in a fixed
order, and refuses with a named reason at whichever check fails.

## The flow

1. The MIL product sends the operator to `/api/id/authorize` with `client_id=opid`.
   Only `odin.infinitumcorporation.ai`, `mil.infinitumcorporation.ai` and the native
   `opid://oauth/callback` are accepted, so a MIL redirect can never land on a consumer page.
2. `OpidIssuer.assess` runs before anything is minted:

   | # | Check | Refusal |
   | - | ----- | ------- |
   | 1 | The account's mail domain is a registered organization | `not_in_organization` |
   | 2 | The organization isn't suspended | `organization_suspended` |
   | 3 | There is a live, unrevoked, unexpired session | `no_session` / `session_expired` |
   | 4 | The sign-in method is one the organization accepts | `weak_authenticator` |
   | 5 | The session reaches the required assurance, and a security key is on the account | `weak_authenticator` |

3. `mintPass` issues a **pass**: 32 random bytes, single-use, bound to the requesting product and
   optionally the route, 90 seconds by default. A stolen URL is worth one redemption, not a login.
4. The product redeems it once (`redeem(value, product)`). Wrong product, expired and already-used
   passes are all `null` and consume nothing.

## Assurance levels

| Level | Reached by |
| ----- | ---------- |
| `AAL1` | synced passkey (restorable on a new phone) |
| `AAL2` | hardware security key, or passkey **+** authenticator code |
| `AAL3` | organization SSO, on the organization's own policy |

`AAL2` is the default floor for a pass and requires an actual security key on the account — a
passkey-only account is refused even if its session somehow reports a higher level.

## Organization control

- `putOrganization` registers an organization (id, name, mail domain, accepted methods, floor).
- `roster` lists live sessions and authenticators with a verdict on each — what an operations
  officer reads before cutting a machine off.
- `revokeSession` cuts one machine off and drops that account's passes.
- `revokeOrganization` suspends an organization and clears every pass in flight. Consumer sign-ins
  are untouched; `assess` refuses until the suspension is lifted.

## Scope of this framework

Implemented: assessment, assurance, passes, roster, revocation, client registration, tests.

Not yet built: the HTTP routes that call `OpidIssuer` (they belong in the issuer's handler beside the
existing `/api/id/*` routes), persistent organization records (in memory here; the Labyrinth
directory is the eventual home), and the OPID sign-in screen itself, which renders the refusal
reasons from `OpidVerdict.reason`.

The wordmark is `CUMULUS://OPID` — no ™, matching the other framework names.
