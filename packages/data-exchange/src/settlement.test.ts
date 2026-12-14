import assert from "node:assert/strict";
import test from "node:test";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { DataExchange } from "./index.ts";

/** An exchange with one listed dataset, on a ledger whose next appends can be made to fail or wait. */
async function listed() {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const hooks: { before?: () => Promise<void> } = {};
  const append = ledger.append.bind(ledger);
  ledger.append = async (...args: Parameters<Ledger["append"]>) => {
    await hooks.before?.();
    return append(...args);
  };
  const dx = new DataExchange(ledger, signer);
  const consent = await dx.consent.grant({ cid: "cid_owner", product: "scalus", scopes: ["usage_metrics"], purpose: "data_licensing" });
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
  return { dx, hooks, consent, dataset };
}

/** Holds the next ledger append until the test releases or fails it. */
function holdNextAppend(hooks: { before?: () => Promise<void> }) {
  let reached = () => {};
  let release = () => {};
  let fail = () => {};
  const waiting = new Promise<void>((resolve) => { reached = resolve; });
  const gate = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = () => reject(new Error("ledger unavailable"));
  });
  hooks.before = () => {
    hooks.before = undefined;
    reached();
    return gate;
  };
  return { waiting, release, fail };
}

test("a payout the ledger refused stays owed and can be settled again", async () => {
  const { dx, hooks, dataset } = await listed();
  const sale = await dx.sell(dataset.id, "buyer", 100);

  hooks.before = async () => { throw new Error("ledger unavailable"); };
  await assert.rejects(dx.settlePayout(sale!.id), /ledger unavailable/);
  assert.equal(dx.revshare.get(sale!.id)?.paid, false);
  assert.equal(dx.revshare.pendingForCid("cid_owner"), 85);

  hooks.before = undefined;
  const payout = await dx.settlePayout(sale!.id);
  assert.equal(payout?.paid, true);
  assert.ok(payout?.paidAt);
  assert.equal(dx.revshare.pendingForCid("cid_owner"), 0);
});

test("overlapping settlements of one sale pay it once", async () => {
  const { dx, dataset } = await listed();
  const sale = await dx.sell(dataset.id, "buyer", 100);
  const results = await Promise.all([dx.settlePayout(sale!.id), dx.settlePayout(sale!.id)]);
  assert.equal(results.filter(Boolean).length, 1);
});

test("a sale whose license is still being issued cannot be settled", async () => {
  const { dx, hooks, dataset } = await listed();
  const held = holdNextAppend(hooks);

  const selling = dx.sell(dataset.id, "buyer", 100);
  await held.waiting;
  const [open] = dx.marketplace.listSales();
  const early = dx.settlePayout(open!.id);
  held.release();

  assert.equal(await early, null);
  const sale = await selling;
  assert.equal((await dx.settlePayout(sale!.id))?.paid, true);
});

test("a failed sale does not relist a dataset whose consent was withdrawn meanwhile", async () => {
  const { dx, hooks, consent, dataset } = await listed();
  const held = holdNextAppend(hooks);

  const selling = dx.sell(dataset.id, "buyer", 100);
  await held.waiting;
  await dx.revokeConsent(consent.id);
  held.fail();

  await assert.rejects(selling, /ledger unavailable/);
  assert.equal(dx.catalog.get(dataset.id)?.status, "revoked");
  assert.equal(dx.listForSale().length, 0);
});
