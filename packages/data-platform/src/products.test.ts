// © Infinitum Corporation®. All rights reserved.
/**
 * The products HRVST feeds through the gateway: +SPCTR CRM activity, ei·det·ic dossiers and the
 * Exchange's own listings. All three are metadata only and opt-in only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { signedHeaders } from "./signing.ts";
import { ALICE, kit, TENANT, TEST_SECRET } from "./testkit.test-util.ts";

function kitWith(product: string) {
  const k = kit();
  k.credentials.add({ key_id: `key_${product}`, product, secret: TEST_SECRET });
  k.platform.policy.put({
    id: `pol_acme_${product}`,
    tenant_id: TENANT,
    product,
    purposes: ["service_operation", "product_analytics", "exchange_licensing", "billing"],
    exportAllowed: true,
    sourceRights: "first_party",
  });
  k.platform.policy.optIn(product, ALICE);
  const send = async (events: unknown[]) => {
    const body = JSON.stringify({ events });
    return k.platform.gateway.ingest(signedHeaders(`key_${product}`, TEST_SECRET, body), body);
  };
  return { k, send };
}

const event = (product: string, type: string, payload: Record<string, unknown>, id: string) => ({
  event_id: id,
  schema_version: "1.0",
  product,
  event_type: type,
  occurred_at: "2026-12-05T09:00:00Z",
  tenant_id: TENANT,
  subject_cid: ALICE,
  object_id: `obj_${id}`,
  purpose: "product_analytics",
  payload,
});

test("+SPCTR CRM deals carry no company name", async () => {
  const { send } = kitWith("spectre-crm");
  const r = await send([event("spectre-crm", "deal.closed", { industry: "logistics", stage: "proposal", outcome: "won", value_usd: 12000, cycle_days: 31 }, "s1")]);
  assert.deepEqual(r.accepted, ["s1"]);
  const bad = await send([event("spectre-crm", "deal.closed", { industry: "logistics" }, "s2")]);
  assert.equal(bad.rejected[0]?.status, 422);
});

test("ei·det·ic dossiers need the opt-in", async () => {
  const { k, send } = kitWith("eidetic");
  k.platform.policy.optOut("eidetic", ALICE);
  const refused = await send([event("eidetic", "dossier.built", { query_type: "domain", matches: 3 }, "e1")]);
  assert.equal(refused.rejected[0]?.status, 403);
  k.platform.policy.optIn("eidetic", ALICE);
  const ok = await send([event("eidetic", "dossier.built", { query_type: "domain", matches: 3, source_class: "public-web" }, "e2")]);
  assert.deepEqual(ok.accepted, ["e2"]);
});

test("Exchange listings are contract-checked", async () => {
  const { send } = kitWith("data-exchange");
  const ok = await send([event("data-exchange", "listing.changed", { state: "listed", privacy_level: "aggregated" }, "l1")]);
  assert.deepEqual(ok.accepted, ["l1"]);
  const bad = await send([event("data-exchange", "listing.changed", { privacy_level: "aggregated" }, "l2")]);
  assert.equal(bad.rejected[0]?.status, 422);
});

test("HRVST provenance and licensee events are accepted as metadata", async () => {
  const k = kit();
  k.credentials.add({ key_id: "key_hrvst", product: "hrvst", secret: TEST_SECRET });
  k.platform.policy.put({ id: "pol_hrvst", tenant_id: TENANT, product: "hrvst", purposes: ["service_operation", "product_analytics", "exchange_licensing", "billing"], exportAllowed: true, sourceRights: "first_party" });
  k.platform.policy.optIn("hrvst", ALICE);
  const body = JSON.stringify({
    events: [event("hrvst", "packet.provenance", { record_hash: "a".repeat(64) }, "p1"), event("hrvst", "packet.kept", {}, "p2")],
  });
  const r = await k.platform.gateway.ingest(signedHeaders("key_hrvst", TEST_SECRET, body), body);
  assert.deepEqual(r.accepted, ["p1", "p2"]);
});
