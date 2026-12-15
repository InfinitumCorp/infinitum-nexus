import { test } from "node:test";
import assert from "node:assert/strict";
import { DataExchange, DATA_LICENSING } from "./index.ts";

const draft = {
  cid: "cid_user",
  product: "veil" as const,
  title: "t",
  description: "d",
  schema: "s",
  sizeEstimate: 1,
  privacyLevel: "anonymized" as const,
  licenseTerms: "CDAT-commercial-1y",
  priceUsd: 10,
  scopes: ["usage"],
};

async function granted() {
  const dx = new DataExchange();
  const consent = await dx.consent.grant({ cid: "cid_user", product: "veil", scopes: ["usage"], purpose: DATA_LICENSING });
  return { dx, consent };
}

test("a draft whose consent is revoked can never be listed or sold", async () => {
  const { dx, consent } = await granted();
  const { dataset } = await dx.packageDataset(draft);

  assert.deepEqual(await dx.revokeConsent(consent.id), { revoked: true, delisted: 0 });
  dx.catalog.updateStatus(dataset.id, "listed");

  assert.equal(dx.catalog.get(dataset.id)?.status, "revoked");
  assert.deepEqual(dx.listForSale(), []);
  assert.equal(await dx.sell(dataset.id, "broker_acme", 10), null);
});

test("a listing saved with a withdrawn consent is neither offered nor sold", async () => {
  const { dx, consent } = await granted();
  const { dataset } = await dx.packageDataset(draft);
  await dx.consent.revoke(consent.id);
  dx.catalog.updateStatus(dataset.id, "listed");

  assert.deepEqual(dx.listForSale(), []);
  assert.equal(await dx.sell(dataset.id, "broker_acme", 10), null);
  assert.equal(dx.marketplace.listSales().length, 0);
});

test("a listing taken down while its sale fails stays down", async () => {
  const { dx } = await granted();
  const { dataset } = await dx.packageDataset(draft);
  dx.catalog.updateStatus(dataset.id, "listed");
  dx.cdat.issue = async () => {
    await dx.revokeOffer(dataset.id, []);
    throw new Error("issue failed");
  };

  await assert.rejects(dx.sell(dataset.id, "broker_acme", 10), /issue failed/);
  assert.equal(dx.catalog.get(dataset.id)?.status, "revoked");
});
