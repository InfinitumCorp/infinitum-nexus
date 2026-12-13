# [HRVST]™ — surveillance and data collection

HRVST turns what a person, their device or their account observes into **Harvest Packets** the person
owns: capture → redact → quality → hold in the Personal Silo → provenance on Firmament → licence on
Exchange, or keep.

This document is the product specification. Delivery status is tracked in
[PRODUCT-DELIVERY.md](../PRODUCT-DELIVERY.md); this file says what the product must do and where each
rule lives.

**HRVST is opt-in only.** Nothing exists for an owner until they consent, and a withdrawal drops the
next packet at once.

## How much HRVST watches

HRVST watches as much as a person's own devices and accounts produce, and nothing outside them:

| Watched | By | What the record keeps | What never crosses |
|---|---|---|---|
| Where the device is | the handset | a 4.9 km cell, a plus-code area, accuracy in metres | the precise fix (unless `maskPrecise` is off) |
| What the browser costs | the tab | tab and visible-tab counts, heap, battery, connection class | which pages are open |
| Which features are used | the app | feature, action, duration | what was typed or shown |
| Mail | the mailbox | sender domain, recipient count, size, subject length, attachments | body, addresses, subject text |
| The room | the handset | one ambient reading validated against its range | audio, images |
| Camera and microphone | the handset | shot type, frames, size, face counts | the pixels and the audio |
| Crossing a zone | the handset | zone label and the direction | the coordinates of the crossing |
| A forecast's inputs | the product | the feature vector, target and horizon | the raw series |
| A dossier | ei·det·ic | match count and source classes | the subject's real handle |

Every Infinitum product contributes one of these. The per-product policy is in
[src/registry.ts](../packages/hrvst/src/registry.ts); the survey of what each product may collect is
`wiring.ts`.

## Two sides

| Side | Package | What it does |
|---|---|---|
| Collection core | `packages/hrvst` | Consent, source adapters, redaction, quality, provenance, silo, licensing, budget, survivor selection, coaching, the product registry |
| Surveillance service | `apps/hrvst` | Live ticket over device, browser, mail, sensor and media sources; the opt-in window API |

Products depend on the core's `wire()` factory, not on the service: the service is a transport, a
sink is equally valid.

## Consent

A grant is per owner and product (`src/consent.ts`). Its scopes are `capture`, `store`, `license`,
`train`, `export`, plus one scope per source. `capture` and `store` always come with a grant;
`export` is the one an owner has to ask for. A grant can be paused, resumed, withdrawn or given a
lifetime; a source scope that is not there means that source is refused.

## The gates, in order

`src/hub.ts` applies them in this fixed order. Every gate records a drop with a reason.

1. **Unknown source** — not a source HRVST knows.
2. **Not owned** — the product does not collect it.
3. **Source off** — the owner switched it off.
4. **No grant / paused / withdrawn / expired / missing scope** — from `checkConsent`.
5. **Rate** — inside the source's interval. A queued packet is judged on its real age, not on the wait.
6. **Catcher** — an interceptor (`src/catcher.ts`): live media while a live session runs, idle fixes
   below 15 % battery, stationary near-duplicates, hidden tabs.
7. **Budget** — the day's allowance for location, cameras or telemetry once it is used up.
8. **Build** — field restriction to the source's declared fields, then the redactor, then precision
   masking (`src/capture.ts`, `src/redact.ts`).
9. **Quality** — below `minQuality` for the product after a **flag** catcher has annotated the packet.
10. **Hold and push** — the packet enters the silo first, then the outbox and the gateway. A full silo
    never loses the packet; the push failure is retried and parked, and a `4xx` reject is recorded.

## Redaction

`src/redact.ts` runs on every source: email, phone, IPv4/IPv6, JWTs, `AKIA`/`sk_`/`ghp_`/`xoxb-`
tokens, `Bearer` and `password=` forms, and free-text coordinates. Precise location is degraded —
geohash cut to 5 characters (≈ 4.9 km), plus code to its area code, lat/lon replaced by `[precise]`
while masking is on. Each replacement is a `Redaction { field, kind, sample }` so the owner can see
what left; the sample is the redacted match, never the raw one.

## Quality

`scoreQuality` blends completeness, freshness and accuracy with weights from the product's policy
(`src/quality.ts`). `qualityReport` explains it field by field. A low score drops the packet.

## Holding and licensing

A packet is held in the Personal Silo on capture (`src/silo.ts`), sealed with if512 (512-bit, two
AES-256-GCM layers) under a per-owner key; an index digest binds the payload to its facts. The silo is
capped and evicts the oldest first.

`src/licence.ts` writes a licence for the uses the owner granted. A licence needs the `license` scope,
and a licence for a third party needs `export`. A hard product additionally needs the source scope
itself. A licence can be **withdrawn**; `permittedUses()` then reports what a later licence may still
take. Withdrawing a licence does not delete the packet — that is a release.

## Provenance

`recordProvenance` appends a Firmament `provenance` record carrying the packet digest, the consent id
and the redaction count. `verifyProvenance` fails if the payload changed since. The ledger keeps
hashes; contents stay in the silo.

## Survivor selection

`selectSurvivors` keeps the most valuable packets under a storage cap: profile coverage first, then
quality, non-location source diversity and recency. It returns keep, drop and the reason each kept
packet earned its place.

## Coaching

`src/coach.ts` compares what the owner holds with their target profile. Sources are measured per day,
categories as counts; it also flags a source whose packets are weak and a gap of three days. It reads
counts, not payloads.

## Budget

`src/budget.ts` is the daily entitlement. Free: 365 locations, 30 telemetry samples, 3 live cameras,
1 export. `pro` lifts each. The day rolls at 00:00 UTC. A bought capability stops costing the
allowance; `usage()` reports used, limit and paid per capability.

## Drop reasons

`src/drop.ts` keeps a bounded ring per owner with the packet id and the reason, so "why was this not
collected" always has an answer.

## Push

`push.ts` seals each queued payload with its own 512-bit key and posts to the collector API, retrying
`429`/`5xx` with backoff. A permanent reject is dropped and recorded; a transient failure stays parked.

## The product contract

```ts
import { wireVeil, Monitor } from "@infinitum/hrvst";

const monitor = new Monitor();
monitor.consent.grant({ owner: "cid:alice", product: "veil", scopes: ["browser_vitals"] });
const veil = wireVeil("cid:alice", monitor.transport, { consent: monitor.consent, silo: monitor.silo });

await veil.collect({ source: "browser_vitals", tabCount: 7, visibleTabs: 2 });
const kept = veil.keep(packet);                       // a store+scope check first
await veil.licensePacket(packet, "cid:broker", "CDAT-research-1y", ["research"]);
```

A collector exposes `collect`, `keep`, `licensePacket`, `withdraw`, `off_`/`on` (switch one source
off and back on), `stats`, `drops_`,
`qualityReport`, `selectSurvivors`, `coach`, `budget`/`purchase`/`usage`, `recordProvenance` and
`flush`. Heads for every product sit next to the registry (`veil.ts`, `spectre.ts`, `fabric.ts`,
`eon.ts`, `aether.ts`, `architect.ts`, `scalvs.ts`, `metatron.ts`, `cumulus.ts`, `firm.ts`,
`firmament.ts`, `eidetic.ts`, `odin.ts`, `exchange.ts`) and `wiring.ts` lists them.

The service layers on top: `Monitor` (consent, silo, transport per process), `SurveillanceService`
(one live window per owner and product), `api.ts` (what an app window calls, answering with receipts)
and `guard.ts` (single-use collector keys). `apps/hrvst` runs the service over HTTP.

## Service API (`apps/hrvst`)

`/healthz` is open. `/v1/consent`, `/v1/push`, `/v1/watcher` and `/v1/coin` need the `HRVST_TOKEN`
bearer (or a guard-minted key); the service binds `127.0.0.1` unless `HRVST_HOST` is set. See
[apps/hrvst/README.md](../apps/hrvst/README.md).

## Gateway contracts

`@infinitum/data-platform` holds the ingest contract. Every HRVST event is metadata only: media, text
and coordinates are refused by the gateway's forbidden-field list, packets must carry `filtered: true`,
and `packet.deleted` purges the packet from every zone, the ontology and the search index. Military
editions (ÆTHER, E(O)N, ODIN°) are refused by the gateway and held only by HRVST.
