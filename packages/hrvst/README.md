# @infinitum/hrvst

HRVST's collection core. Every Infinitum product feeds it; the owner decides what survives.

Capture → redact → quality → hold in the Personal Silo → provenance on Firmament → licence on
Exchange, or keep. Nothing exists until the owner consents, and a withdrawal drops the next packet at
once. The product specification, every gate and the privacy rules are in
[`docs/HRVST.md`](../../docs/HRVST.md).

```ts
import { Monitor, wireVeil } from "@infinitum/hrvst";

const monitor = new Monitor();                     // or pass a transport for the service
monitor.consent.grant({ owner: "cid:alice", product: "veil", scopes: ["browser_vitals"] });
const veil = wireVeil("cid:alice", monitor.transport, { consent: monitor.consent, silo: monitor.silo });
await veil.collect({ source: "browser_vitals", tabCount: 7, visibleTabs: 2 });
```

## What a capture passes

Fields are restricted to what the source declares, the redactor runs, precise location is masked,
quality is scored, the budget is checked and the packet is held before it is pushed. Every gate records
a drop reason, so "why was this not collected" always has an answer (`drops()`).

## The pieces

| Module | What it does |
|---|---|
| `consent.ts` | Grants per owner and product, scopes per source, pause, withdraw, expiry |
| `redact.ts` | Emails, phones, IPs, tokens, secrets, coordinates, precision |
| `source.ts`, `location.ts`, `telemetry.ts`, `sensor.ts`, `media.ts` | The sources, their shapes and validation |
| `quality.ts` | Completeness, freshness and accuracy, weighted per product |
| `rate.ts`, `budget.ts`, `catcher.ts` | Sampling, daily entitlement, interceptors |
| `silo.ts`, `licence.ts`, `provenance.ts` | Holding, licensing with withdrawal, Firmament records |
| `drop.ts`, `coach.ts`, `survivor.ts` | Reasons, what to capture more of, what to keep under a cap |
| `policy.ts`, `registry.ts`, `wiring.ts` | Per-product policy, the product list, the wiring survey |
| `hub.ts`, `monitor.ts`, `service.ts`, `api.ts` | The collector, the monitor, the service and the window API |
| `push.ts`, `outbox` | Gateway delivery with retry and a parking queue |

Military products (ÆTHER, E(O)N, ODIN) are held by `militaryHold`. Consent and a person are
required before a hold is released, and the release is never exchangeable. The public +SPCTR
product stays outside that list; its MIL workspace is `spectre-mil` in `@infinitum/mil`.

Per-product heads sit next to the registry: `veil.ts`, `spectre.ts`, `eidetic.ts`, `fabric.ts`,
`cumulus.ts`, `metatron.ts`, `eon.ts`, `aether.ts`, `odin.ts`, `architect.ts`, `scalvs.ts`,
`firm.ts`, `firmament.ts`, `exchange.ts`.

## Testing

`node --test --experimental-strip-types src/*.test.ts`, plus `tsc -p . --noEmit`. `testkit.ts` has the
in-memory sink; the clock is injectable everywhere it matters.
