import assert from "node:assert/strict";
import test from "node:test";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { DataExchange } from "./index.ts";

async function listed() {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const payments: Record<string, unknown>[] = [];
  const append = ledger.append.bind(ledger);
  ledger.append = async (...args: Parameters<Ledger["append"]>) => {
    if (args[0].type === "payment") payments.push(args[0].payload as Record<string, unknown>);
    return append(...args);
  };
  const dx = new DataExchange(ledger, signer);
  await dx.consent.grant({ cid: "cid_owner", product: "scalus", scopes: ["usage_metrics"], purpose: "data_licensing" });
  const { dataset } = await dx.packageDataset({
    cid: "cid_owner",
    product: "scalus",
    title: "Task patterns",
    description: "Aggregated",
    schema: "x",
    sizeEstimate: 1,
    privacyLevel: "aggregated",
    licenseTerms: "CDAT-research-1y",
    priceUsd: 100,
    scopes: ["usage_metrics"],
  });
  dx.catalog.updateStatus(dataset.id, "listed");
  return { dx, dataset, payments };
}

test("an amount under one cent, or too large to count in cents, sells nothing", async () => {
  const { dx, dataset, payments } = await listed();
  for (const amountUsd of [0.001, 0.0049, 1e300, Number.MAX_SAFE_INTEGER]) {
    assert.equal(await dx.sell(dataset.id, "buyer", amountUsd), null, `amount ${amountUsd}`);
  }
  assert.equal(dx.catalog.get(dataset.id)?.status, "listed");
  assert.equal(dx.marketplace.listSales().length, 0);
  assert.equal(dx.cdat.list().length, 0);
  assert.equal(payments.length, 0);
});

test("the license and the ledger carry the same whole-cent amount as the sale", async () => {
  const { dx, dataset, payments } = await listed();
  const sale = await dx.sell(dataset.id, "buyer", 10.004);
  assert.equal(sale?.amountUsd, 10);
  const token = dx.cdat.get(sale!.cdatTokenId!);
  assert.equal(token?.amountUsd, 10);
  assert.equal(token?.amountUsdCents, 1000);
  assert.equal(payments[0]?.amountUsd, 10);
});
