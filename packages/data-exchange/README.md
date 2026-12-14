# @infinitum/data-exchange

Opt-in Cumulus Data Exchange backend.

## Features
- Explicit consent recorded on Firmament
- Dataset catalog per product
- Marketplace for data brokers
- Contributor revenue share per product: 85% by default, 70% for FABRIC (per infinitum-revenue catalog.ts)
- One soulbound CDAT license token per sale (`CdatLicense.sol` + off-chain issuer)

## Usage
```ts
import { DataExchange } from "@infinitum/data-exchange";

const dx = new DataExchange();
// The person must grant consent first; packageDataset never creates one.
await dx.consent.grant({ cid, product, scopes: ["usage_metrics"], purpose: "data_licensing" });
const { dataset } = await dx.packageDataset({ /* ... */ });
dx.catalog.updateStatus(dataset.id, "listed");
const sale = await dx.sell(dataset.id, "broker_id", 100);
const cdat = dx.cdat.get(sale.cdatTokenId);
```

`dx.mintCalldata(tokenId)` is the ABI-encoded `CdatLicense.mint` call (`0x01d47bed`) to submit on Base.
Pass a snapshot path as the third `DataExchange` argument to persist the catalog, consents, sales, CDAT tokens, and payouts across restarts. `settlePayout(saleId)` marks the owner's share paid.
License and payment records are appended to Firmament when a ledger and signer are passed to `DataExchange`.

## Product integration
Each product collector:
1. Anonymizes / aggregates data
2. Calls packageDataset(), which throws `ConsentRequiredError` unless an active `data_licensing` consent exists; the collector then returns `skippedReason: "consent_required"`
3. `revokeConsent(consentId)` revokes and takes down every draft or listed dataset that relied on it. A revoked dataset cannot be relisted (package a new one), and `sell` refuses a dataset whose consent is withdrawn

## Verified packaging from an owner's catalogue

`packageDataset()` lists what a collector is told. `packageVerified()` lists what an owner actually
holds, after HRVST has checked it: a licence is written into every packet, so `revokeOffer()` can
withdraw them again and the listing says what it really contains.

A listing must be able to say who consented, which packets back it and what a buyer gets. `gate()`
checks all three and names the one thing to fix (`no_grant`, `no_packets`, `no_use`, `size`). A packet
is listable only when it is not withdrawn, not expired and still carries a permitted use.

```ts
const result = await dx.packageVerified({
  cid, product: "veil", uses: ["research"], sizeEstimate: bytes,
  title: "Walks", description: "Coarse fixes", schema: "geohash",
  licenseTerms: "CDAT-research-1y", priceUsd: 40, privacyLevel: "aggregated",
  catalogue: packets,        // the owner's harvest packets
  scopes: grant.scopes,      // their HRVST consent: needs `license`
});
if (result.ok) await dx.revokeOffer(result.dataset.id, result.licences);
```

`createCollectors(dx, supply)` takes an optional supply source, so a collector lists from the owner's
real catalogue and reports `no_packets` or `no_license_scope` instead of an empty shell. Without a
supply every collector keeps its old fixed blurb. `previewOffer()` shows what a catalogue would list
as before anything is created.

Private by default. Military/ODIN° data excluded.

`products.ts` reads HRVST's product registry: `listable()`, `listableSources()` and `excluded()` keep the
exchange and the registry from disagreeing about what may be listed.
Government workloads never enter the public exchange.
