# Infinitum MIL — build plan and contracts

Status: **built** — all nine. Every claim below is backed by a test in this
repository. No deployment, and no hardware flight or bench result, is claimed.

## What "MIL" is

A MIL edition is the military variant of one product. The four rules an edition
must keep are already written down: an edition never reports to the public Data
Exchange (`packages/data-exchange/src/collectors.ts`), never earns or carries
$AETHR rewards (`packages/aether/docs/SPEC.md`), is not described in public
token, data-sale or marketing material, and needs a person's approval before it
is claimed (//RULES// §7).

`packages/hardware/src/catalog.ts` already marked seven products as having one.
This plan built all of them, plus the two MIL wordmarks that already existed in
`packages/brand`, so the suite has one consistent contract.

## The nine builds

| # | Build | Product | Where | Done when | Built |
| --- | --- | --- | --- | --- | --- |
| MIL-01 | Edition contract | shared | `packages/mil` | catalog agrees with the edition registry, in both directions, under test | yes |
| MIL-02 | MIL wordmarks | brand | `packages/brand` | every MIL edition renders `mark™ MIL`; public marks unchanged | yes |
| MIL-03 | MIL platforms | DAEMON, SLUG, ORBIS, POLLEN | `packages/hardware` | each MIL platform has its own id, tasking and approval gate | yes |
| MIL-04 | MIL base station | Flower | `packages/hardware` | MIL Flower only sees and docks MIL platforms | yes |
| MIL-05 | MIL sensor fusion | >_ARGUS | `packages/argus` | MIL picture is gated by classification and signs evidence | yes |
| MIL-06 | MIL wearable | E(O)N | `packages/eon` | MIL key hierarchy, short SAS, wipe proof | yes |
| MIL-07 | MIL mesh | ÆTHER | `packages/aether` | a MIL node relays MIL packets only, receipts included | yes |
| MIL-08 | MIL offload | all platforms | `packages/mil` | nothing for a MIL product reaches the public exchange | yes |
| MIL-09 | MIL approval seal | #THRONE | `packages/mil` | unpublished material cannot carry the seal until a person approves | yes |

## What was deliberately not built

- Deployment, secrets and DNS (//RULES// §7 are a person's). This is source and tests.
- Real envelopes per airframe and chassis. `packages/autonomy`'s planning defaults
  are the stand-in, and the MIL variants declare their differences as software
  behaviour, not measured specifications.
- End-to-end encryption for ÆTHER, which its SPEC already leaves to a vetted library.
- A CDAT or token surface for MIL. It earns nothing (rule 2), so there is nothing
  to settle.

## Shared contracts (MIL-01)

These ids and types are fixed before any product build starts.

```ts
export type MilEditionId =
  | "daemon-mil" | "slug-mil" | "orbis-mil" | "pollen-mil" | "flower-mil"
  | "eon-mil" | "argus-mil" | "aether-mil" | "throne-mil";
```

- `{ product }-mil` is the edition id for a hardware product. The two software
  editions keep the ids they already have in the brand registry, which are also
  their wordmark ids.
- `MIL_EDITIONS` is the registry. `assertMilEdition(id)` throws on anything
  else. `isMilEdition(id)` narrows.
- `MIL_RULES` states the four rules as data, and
  `checkMilRules({ reportsToExchange, earnsRewards, publicMaterial })` returns the
  violated rule ids.

A test asserts the edition registry and `HARDWARE_CATALOG[].hasMilEdition` agree
in both directions, in `packages/mil`, because `hardware` already depends on
`geo-dat` and adding `mil` there would make a cycle.

## Rule: MIL never reaches the public Data Exchange (MIL-08)

The collectors are keyed by the public `ProductId`, so nothing stops a MIL
sample being handed to them. `offload(product, cid, collector?, sample?)` in
`packages/mil` treats any MIL edition id (`eon-mil`) *and* any bare MIL product
(`eon`, `daemon`) as local: it returns `{ delivered: false, reason }` and never
calls the collector, even though `eon` and `aether` do have public collectors.
A public product without a collector throws, because `delivered: true` must mean
an envelope was actually produced. The collector `opts` is unused by every
collector today, so the sample rides there. `MIL_SAMPLES` gives each platform a
shape to fill; the tests hold the hardware samples to the catalog telemetry and
the `eon` sample to the `eon` collector schema.

## Rule: a person approves material before it is public (MIL-09)

`createClaim(edition, material)` records a claim that is `unpublished` until
`approveClaim(claim, approver)` runs. `seal(claim)` throws while unpublished, so
no page can render a MIL wordmark next to unapproved copy. A claim is bound to
its material by a sha256 of the text.

## Do not touch

- `packages/data-exchange/src/types.ts` `ProductId` and the 14 collectors. MIL
  data stays outside the public exchange by design (MIL-08); adding products
  there would change public sale surface.
- `packages/aether/docs/SPEC.md` wire format. MIL does not change the packet.
- Anything deployed. This plan is source and tests only; `DEPLOY.md` steps are
  for a person.
