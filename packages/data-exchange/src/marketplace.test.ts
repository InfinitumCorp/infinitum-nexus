import { test } from "node:test";
import assert from "node:assert/strict";
import { DatasetCatalog } from "./catalog.ts";
import { DataMarketplace } from "./marketplace.ts";

const broker = () => ({ name: "Acme Data", contact: "ops@acme.example", verified: true, allowedCategories: ["agriculture"] });
const dataset = () => ({
  ownerCid: "cid_owner", product: "hrvst" as const, title: "Harvest", description: "d",
  schema: "s", sizeEstimate: 1, privacyLevel: "aggregated" as const, licenseTerms: "CDAT-commercial-1y", priceUsd: 10,
});

test("brokers registered in the same millisecond get distinct ids", () => {
  const market = new DataMarketplace(new DatasetCatalog());
  const a = market.registerBroker(broker());
  const b = market.registerBroker(broker());
  assert.notEqual(a.id, b.id);
  assert.equal(market.listBrokers().length, 2);
});

test("a sale splits the amount by the dataset's rev share", () => {
  const catalog = new DatasetCatalog();
  const ds = catalog.create({ ...dataset(), status: "listed" });
  const market = new DataMarketplace(catalog);
  const sale = market.purchase({ datasetId: ds.id, buyerId: "cid_buyer", amountUsd: 10 });
  assert.ok(sale);
  assert.equal(sale.amountUsd, 10);
  assert.equal(sale.userShareUsd + sale.platformShareUsd, 10);
  assert.equal(catalog.get(ds.id)?.status, "sold");
});

test("a purchase needs a listed dataset and a positive amount", () => {
  const catalog = new DatasetCatalog();
  const draft = catalog.create(dataset());
  const market = new DataMarketplace(catalog);
  assert.equal(market.purchase({ datasetId: draft.id, buyerId: "cid_buyer", amountUsd: 5 }), null);
  catalog.updateStatus(draft.id, "listed");
  assert.equal(market.purchase({ datasetId: draft.id, buyerId: "cid_buyer", amountUsd: 0 }), null);
  assert.equal(market.purchase({ datasetId: "ds_missing", buyerId: "cid_buyer", amountUsd: 5 }), null);
});
