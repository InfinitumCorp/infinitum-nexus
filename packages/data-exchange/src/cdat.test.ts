import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { CdatIssuer, termDurationMs } from "./cdat.ts";

test("term duration parses years and days", () => {
  assert.equal(termDurationMs("CDAT-commercial-1y"), 365 * 24 * 60 * 60 * 1000);
  assert.equal(termDurationMs("CDAT-research-30d"), 30 * 24 * 60 * 60 * 1000);
  assert.equal(termDurationMs("no-duration"), 365 * 24 * 60 * 60 * 1000);
});

test("issue writes license and payment on Firmament", async () => {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const issuer = new CdatIssuer(ledger, signer);

  const token = await issuer.issue({
    datasetId: "ds_1",
    saleId: "sale_1",
    licensee: "broker_acme",
    ownerCid: "cid_user",
    terms: "CDAT-commercial-1y",
    amountUsd: 100,
    userShareUsd: 85,
    platformShareUsd: 15,
  });

  assert.equal(token.tokenId, "cdat_1");
  assert.equal(token.onchainId, 1);
  assert.equal(token.amountUsdCents, 10000);
  assert.equal(issuer.isActive(token.tokenId), true);
  assert.ok(token.firmamentTx);
  assert.ok(token.paymentTx);

  assert.equal(issuer.mintIntent(token), null, "no wallet means no mint, not the zero address");
  const wallet = "0x1111111111111111111111111111111111111111";
  const intent = issuer.mintIntent(token, wallet);
  assert.equal(intent?.function, "mint");
  assert.equal(intent?.args.licensee, wallet);
  assert.equal(intent?.args.datasetId, "ds_1");
  assert.equal(intent?.args.amountUsdCents, 10000);

  const entries = await ledger.entries();
  assert.deepEqual(entries.map((e) => e.type), ["license", "payment"]);
  assert.equal((await ledger.verify()).ok, true);

  assert.equal(await issuer.burn(token.tokenId), true);
  assert.equal(issuer.isActive(token.tokenId), false);
  assert.equal((await ledger.entries()).at(-1)?.type, "revoke");
});

const sale = (n: number) => ({
  datasetId: `ds_${n}`,
  saleId: `sale_${n}`,
  licensee: `broker_${n}`,
  ownerCid: "cid_user",
  terms: "CDAT-commercial-1y",
  amountUsd: 100,
  userShareUsd: 85,
  platformShareUsd: 15,
});

test("sales that overlap get separate token ids and keep every license", async () => {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const issuer = new CdatIssuer(ledger, signer);

  const tokens = await Promise.all([1, 2, 3].map((n) => issuer.issue(sale(n))));

  assert.deepEqual(tokens.map((t) => t.tokenId), ["cdat_1", "cdat_2", "cdat_3"]);
  assert.deepEqual(issuer.list().map((t) => t.saleId), ["sale_1", "sale_2", "sale_3"]);
  assert.equal(issuer.exportState().nextOnchainId, 4);
  const licensed = (await ledger.entries()).filter((e) => e.type === "license");
  assert.deepEqual(licensed.map((e) => e.payload.tokenId), ["cdat_1", "cdat_2", "cdat_3"]);
});

test("a failed issue does not block or skip the next one", async () => {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const append = ledger.append.bind(ledger);
  let failOnce = true;
  ledger.append = async (input, by) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("ledger down");
    }
    return append(input, by);
  };
  const issuer = new CdatIssuer(ledger, signer);

  const [first, second] = await Promise.allSettled([issuer.issue(sale(1)), issuer.issue(sale(2))]);

  assert.equal(first.status, "rejected");
  assert.equal(second.status === "fulfilled" && second.value.tokenId, "cdat_1");
  assert.equal(issuer.list().length, 1);
});
