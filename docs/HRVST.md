# [HRVST]™ — surveillance and data collection

HRVST turns what a person (or their device, or their account) observes into **Harvest Packets** the
person owns. Capture → privacy filter → provenance on Firmament → Personal Silo or licence on
Cumulus Exchange.

This document is the product specification. It covers what is collected, how a single packet is
built, every gate that can drop it, and the contract every other Infinitum product uses to feed
HRVST. Delivery status is tracked in [PRODUCT-DELIVERY.md](../PRODUCT-DELIVERY.md); this file says
what the product must do.

**HRVST is opt-in only.** Nothing exists for an owner until they have consented, and a withdrawn
consent drops new packets from that owner immediately.

## Two sides

| Side | Package | What it does |
|---|---|---|
| Collection core | `packages/hrvst` | Consent, capture adapters, redaction, quality scoring, provenance, silo, licensing, budget, survivor selection, profile coaching, push to the gateway, the product registry |
| Surveillance service | `apps/hrvst` | Runner over live sources (device location, browser vitals, mail, sensors, media), the opt-in REST API, the collector API other products push into |

Products never depend on the service. They depend on the core's `wire()` factory, which gives them a
scoped collector backed by a transport (the service in production, an in-process sink in tests).

## Collected sources

Each source is tagged with how it is captured and what it carries.

| Source | Capture | Carries | Default record interval |
|---|---|---|---|
| `location` | device | own position, geohash, plus code, accuracy | 15 s |
| `browser_vitals` | browser | tab counts, page visibility, memory pressure, battery, connection type | 60 s |
| `app_activity` | account | feature opens, active duration, session end | event |
| `mail_metadata` | account | sender domain, recipient count, size, subject length; never the body | event |
| `sensor` | device | ambient light, pressure, noise dB, motion, temperature | 5 s |
| `media` | device | capture type, byte size, redaction counts; never the pixels | event |
| `geofence` | device | entering/leaving a named zone | event |
| `forecast_feature` | account | the aggregates a model consumes | batch |

Sources are declared in `src/registry.ts`. A collector may only submit a source its product owns.

## Packet anatomy

`src/capture.ts` builds a packet from a `Capture`:

- `source`, `capture` (device/account/browser), `mediaType`, `byteSize`
- `payload` — already redacted by the source adapter
- `redactions` — what the filter removed and why
- `consentId` + `consentScopes` — the grant that permitted the packet
- `quality` — `completeness · freshness · accuracy`, each 0–1, aggregated with weights from the
  product's `CollectionPolicy` (`src/quality.ts`)
- `permittedUses` — the intersection of the consent scopes, the product's policy and the owner's
  own permitted uses (`src/license.ts`)
- `expiresAt` — from the shortest of the product retention (policy) and the consent expiry
- `observedAt`, `device`, `appVersion`
- `provenanceRef` after `recordProvenance()`, `gatewayEventId` after `pushPacket()`

## Gates — every one can drop a packet

In the order the hub applies them (`src/hub.ts`):

1. **Unknown source** — the product does not own the source.
2. **No consent** — no active grant for (owner, product), or the source scope is not granted.
3. **Expired consent** — the longest-lived grant is past its expiry.
4. **Sampling** — the product's rate is above target; the packet is dropped at the rate interval
   and the drop is counted.
5. **Catcher** — an owner-registered catcher for the source wants the raw value first.
6. **Redactor** — every source adapter's redactor runs and rewrites the payload.
7. **Classification** — `restricted` and `sensitive` sources carry precise location and are masked by
   default; masking is logged as a redaction.
8. **Quality** — below `CollectionPolicy.minQuality`.
9. **Daily entitlement** — the product's plan gates capabilities (`365` location, `30` telemetry,
   `3` live cameras, `1` export per day on the free tier, `Infinity` on paid).
10. **Push** — the transport accepts or rejects; a rejection is retried with backoff, then parked in
    the outbox (`push.ts`).

An owner can also **pause** collection entirely, and a product switch-off does the same per product.

## Redaction

`src/redact.ts` is applied by every source adapter:

- email → `[email]`; phone → `[phone]`; IP → `[ip]`
- JWT, AWS access keys, `sk_`/`ghp_`/`xoxb-`/`AKIA`-shaped tokens → `[token]`
- `Bearer` tokens and `password=`/`secret=`/`token=` assignments → `[secret]`
- coordinates in free text → `[lat,lon]`
- precise location: a geohash is truncated to cell precision (5 chars ≈ 4.9 km) and a plus code to
  its area code; with `maskPrecise` on, the numeric lat/lon is replaced by `[precise]`

Every replacement is returned as a `Redaction { field, kind, sample }`, so the owner can see what
left.

## Quality

`scoreQuality` rewards a full payload, a fresh observation and a tight accuracy figure, weighted per
product. `qualityReport` explains the score field by field. Low scores drop the packet; they are
never silently pushed.

## Licensing and the silo

A packet can be **kept** in the Personal Silo or **licensed** (`src/license.ts`). A licence takes
only the permitted uses the owner granted, records `licensePacket` facts, and can be **withdrawn**,
which purges the packet from the silo and from the gateway (`packet.deleted`).

## Survivor selection

An owner with a storage cap keeps the most valuable packets: `selectSurvivors` ranks by coverage of
the owner's target profile dimensions, collecting sources, quality, storage cost and recency, then
returns the packets to keep and the ones to drop (`src/survivor.ts`).

## Profile coaching

`src/coach.ts` compares what the owner has captured with their own target profile (the things they
want in their data) and returns what to capture more of, in plain language. It never reads packet
payloads outside the profile dimensions.

## Budget

`src/budget.ts` is the daily entitlement per plan. Free tier: `365` location captures, `30` telemetry
samples, `3` live cameras, `1` export. Paid (`pro`) lifts every limit. An over-budget capability
returns `{ allowed: false }` and the reason; the hub drops the packet.

## Drop explanations

Every gate result is recorded with the packet id and a reason string. `src/drop.ts` keeps a bounded
ring per owner so a UI can answer "why was this not collected?".

## Provenance

`recordProvenance` appends a Firmament `provenance` record with the packet digest, the consent id and
the redaction counts. The ledger keeps hashes; payload contents stay in the silo.

## Push

`push.ts` sends the packet to the gateway (`POST /v1/collect`) with the collector key, retries
`429`/`5xx` with exponential backoff, and parks anything still failing in the outbox. A `4xx` reject
is dropped and recorded with its reason.

## The product contract

```ts
import { wire } from "@infinitum/hrvst";

const hrvst = wire({
  product: "spectre",
  userId: "cid:acme:alice",
  workspaceId: "org_acme",
  consent: await grants.store(owner),      // the owner's HRVST grants
  transport: serviceTransport(env),        // or a sink for tests
  now: () => new Date(),                   // optional clock for tests
});

await hrvst.collect({ source: "mail_metadata", payload: { senderDomain: "acme.com" } });
await hrvst.keep(id);      // or hrvst.license(id, terms)
```

`wire()` returns the product's collector with `capture` aliased to `collect`, `license` to `licensePacket`,
plus `keep`, `pause`, `resume`, `stats`, `qualityReport`, `selectSurvivors`, `coach`, `budget`,
`recordProvenance`, `pushPacket`, `flush` and `drops`.

Each product has its own minimal collector so a product only sees the sources it owns:
`spectre.ts`, `veil.ts`, `fabric.ts`, `eon.ts`, `aether.ts`, `architect.ts`, `scalvs.ts`,
`metatron.ts`, `cumulus.ts`, `firm.ts`, `firmament.ts`, `eidetic.ts`, `odin.ts` (registry-only) and
`cumulusExchange.ts`.

## Service API (`apps/hrvst`)

Opt-in REST, plus the collector API. `HRVST_TOKEN` is required for the collector API;
`HRVST_READ_TOKEN` for reads. See [apps/hrvst/README.md](../apps/hrvst/README.md).

## Gateway contracts

`@infinitum/data-platform` holds the ingest contract. Every HRVST event is metadata only: media,
text, coordinates and location are refused by the gateway's forbidden-field list, packets carry
`filtered: true`, and `packet.deleted` purges the packet from every zone, the ontology and the search
index.
