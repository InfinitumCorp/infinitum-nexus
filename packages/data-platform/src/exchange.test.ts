// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Catalog } from "./catalog.ts";
import { ExportRefused, prepareOffer, type OfferInput } from "./exchange.ts";
import { PolicyService, MemoryTenancy } from "./policy.ts";
import { PrivacyBudget } from "./privacy.ts";

function setup(over: Partial<Parameters<Catalog["register"]>[0]> = {}) {
  const catalog = new Catalog();
  catalog.register({
    id: "d",
    zone: "curated",
    table: "curated/d",
    description: "desc",
    owners: ["o"],
    classification: "internal",
    purposes: ["exchange_licensing"],
    glossary: {},
    upstream: [],
    transformation_version: "v1",
    expires_after_days: null,
    exportable: true,
    ...over,
  });
  const policy = new PolicyService(new MemoryTenancy());
  policy.put({ id: "p1", tenant_id: "t1", product: "cumulus-cloud", purposes: ["exchange_licensing"], exportAllowed: true, sourceRights: "first_party" });
  const rows = Array.from({ length: 60 }, (_, n) => ({ tenant: "t1", person: `p${n}`, g: "a" }));
  const input: OfferInput = {
    catalog,
    policy,
    budget: new PrivacyBudget(1),
    datasetId: "d",
    product: "cumulus-cloud",
    title: "T",
    rows,
    tenantColumn: "tenant",
    personColumn: "person",
    groupColumn: "g",
    groups: ["a"],
    epsilon: 0.5,
    licenseTerms: "x",
    priceUsd: 1,
    noise: () => 0,
  };
  return { catalog, input };
}

test("unknown dataset is refused", () => {
  const { input } = setup();
  assert.throws(() => prepareOffer({ ...input, datasetId: "nope" }), /unknown dataset nope/);
});

test("restricted datasets and datasets lacking the exchange purpose are refused", () => {
  assert.throws(() => prepareOffer(setup({ classification: "restricted" }).input), /restricted/);
  assert.throws(() => prepareOffer(setup({ purposes: [] }).input), /exchange_licensing/);
});

test("tenants without any policy record are refused", () => {
  const { input } = setup();
  const rows = [...input.rows, { tenant: "ghost", person: "x", g: "a" }];
  assert.throws(() => prepareOffer({ ...input, rows }), /tenant ghost has not allowed export/);
});

test("all failing gates are reported together", () => {
  const { input } = setup({ exportable: false, classification: "restricted" });
  try {
    prepareOffer({ ...input, product: "aether" });
    assert.fail("expected refusal");
  } catch (e) {
    assert.ok(e instanceof ExportRefused);
    assert.ok(e.reasons.length >= 3, e.reasons.join("|"));
  }
});

test("a refused offer does not spend privacy budget; an accepted one does", () => {
  const { input } = setup({ exportable: false });
  assert.throws(() => prepareOffer(input), ExportRefused);
  assert.equal(input.budget.remaining("d"), 1);
  const ok = setup().input;
  const offer = prepareOffer(ok);
  assert.equal(offer.tenants, 1);
  assert.equal(offer.epsilon, 0.5);
  assert.equal(ok.budget.remaining("d"), 0.5);
});

test("offer is refused once the dataset budget is exhausted", () => {
  const { input } = setup();
  prepareOffer({ ...input, epsilon: 1 });
  assert.throws(() => prepareOffer(input), /budget exhausted/);
});

test("invalid prices are refused before any privacy budget is spent", () => {
  const { input } = setup();
  for (const priceUsd of [-1, NaN, Infinity]) {
    assert.throws(() => prepareOffer({ ...input, priceUsd }), /priceUsd/);
  }
  assert.equal(prepareOffer(input).priceUsd, 1);
});
