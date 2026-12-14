import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { CdatIssuer } from "./cdat.ts";
import { DataExchange, DATA_LICENSING } from "./index.ts";

/** A ledger whose writes can be switched off. */
function flakyLedger() {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const append = ledger.append.bind(ledger);
  const state = { down: false };
  ledger.append = async (...args: Parameters<Ledger["append"]>) => {
    if (state.down) throw new Error("ledger down");
    return append(...args);
  };
  return { ledger, signer, state };
}

test("a revoke the ledger refused still takes the data off sale, stays saved, and can be recorded later", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "dx-revoke-")), "state.json");
  const { ledger, signer, state } = flakyLedger();
  const dx = new DataExchange(ledger, signer, file);
  const consent = await dx.consent.grant({ cid: "cid_user", product: "veil", scopes: ["usage"], purpose: DATA_LICENSING });
  const { dataset } = await dx.packageDataset({
    cid: "cid_user",
    product: "veil",
    title: "t",
    description: "d",
    schema: "s",
    sizeEstimate: 1,
    privacyLevel: "anonymized",
    licenseTerms: "CDAT-commercial-1y",
    priceUsd: 10,
    scopes: ["usage"],
  });

  dx.catalog.updateStatus(dataset.id, "listed");

  state.down = true;
  await assert.rejects(dx.revokeConsent(consent.id), /ledger down/);
  await dx.flush();

  assert.equal(dx.catalog.get(dataset.id)?.status, "revoked");
  assert.equal(await dx.sell(dataset.id, "broker_acme", 10), null);

  const restarted = new DataExchange(ledger, signer, file);
  await restarted.load();
  assert.equal(restarted.consent.get(consent.id)?.granted, false);
  assert.equal(restarted.catalog.get(dataset.id)?.status, "revoked");

  state.down = false;
  assert.equal((await restarted.revokeConsent(consent.id)).revoked, true);
  assert.equal((await ledger.entries()).at(-1)?.type, "revoke");
});

test("a burn the ledger refused leaves the license dead and can be recorded on retry, once", async () => {
  const { ledger, signer, state } = flakyLedger();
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
  const revokes = async () => (await ledger.entries()).filter((e) => e.type === "revoke").length;

  state.down = true;
  await assert.rejects(issuer.burn(token.tokenId), /ledger down/);
  assert.equal(issuer.isActive(token.tokenId), false);

  // The unrecorded burn survives a restart.
  const restarted = new CdatIssuer(ledger, signer);
  restarted.importState(JSON.parse(JSON.stringify(issuer.exportState())));
  assert.equal(restarted.isActive(token.tokenId), false);

  state.down = false;
  assert.deepEqual(
    await Promise.all([restarted.burn(token.tokenId), restarted.burn(token.tokenId)]),
    [true, false],
  );
  assert.equal(await revokes(), 1);
  assert.equal(await restarted.burn(token.tokenId), false);
  assert.equal(await revokes(), 1);
});
