// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { Catalog } from "./catalog.ts";
import { ExportRefused, prepareOffer, type OfferInput } from "./exchange.ts";
import { MemoryTenancy, PolicyService } from "./policy.ts";
import { PrivacyBudget } from "./privacy.ts";
import type { QualityReport } from "./quality.ts";
import type { Dataset } from "./catalog.ts";

function dataset(over: Partial<Omit<Dataset, "deletions" | "quality">> = {}): Omit<Dataset, "deletions" | "quality"> {
  return {
    id: "curated.x",
    zone: "curated",
    table: "curated/x",
    description: "Counts of x.",
    owners: ["data-platform"],
    classification: "internal",
    purposes: ["product_analytics", "exchange_licensing"],
    glossary: {},
    upstream: [],
    transformation_version: "x@1.0.0",
    expires_after_days: 30,
    exportable: true,
    ...over,
  };
}

function setup(over: Partial<Omit<Dataset, "deletions" | "quality">> = {}) {
  const catalog = new Catalog();
  catalog.register(dataset(over));
  const policy = new PolicyService(new MemoryTenancy());
  const allow = (t: string, purposes: ("service_operation" | "exchange_licensing")[] = ["service_operation", "exchange_licensing"], exportAllowed = true) =>
    policy.put({ id: `pol_${t}`, tenant_id: t, product: "cumulus-cloud", purposes, exportAllowed, sourceRights: "first_party" });
  allow("t1");
  const rows = Array.from({ length: 40 }, (_, n) => ({ tenant: "t1", person: `p${n}`, kind: n % 2 ? "a" : "b" }));
  const input: OfferInput = {
    catalog,
    policy,
    budget: new PrivacyBudget(2),
    datasetId: "curated.x",
    product: "cumulus-cloud",
    title: "X",
    rows,
    tenantColumn: "tenant",
    personColumn: "person",
    groupColumn: "kind",
    groups: ["a", "b"],
    epsilon: 1,
    licenseTerms: "CDAT-1y",
    priceUsd: 50,
    noise: () => 0,
  };
  return { catalog, policy, allow, input };
}

const failingReport: QualityReport = { dataset: "curated.x", rows: 1, ok: false, checked_at: new Date().toISOString(), results: [] };

test("an allowed offer carries aggregates, tenant count, epsilon and terms but no rows", () => {
  const { input } = setup();
  const o = prepareOffer(input);
  assert.deepEqual(o.counts, { a: 20, b: 20 });
  assert.equal(o.tenants, 1);
  assert.equal(o.epsilon, 1);
  assert.equal(o.priceUsd, 50);
  assert.equal(o.licenseTerms, "CDAT-1y");
  assert.equal(o.description, "Counts of x.");
  assert.deepEqual(JSON.parse(o.schema), { group: "kind", value: "noisy distinct people" });
  assert.ok(!Number.isNaN(Date.parse(o.generated_at)));
  assert.ok(!JSON.stringify(o).includes("p1"), "no person ids");
});

test("unknown dataset is refused", () => {
  const { input } = setup();
  assert.throws(() => prepareOffer({ ...input, datasetId: "nope" }), (e: unknown) => e instanceof ExportRefused && /unknown dataset nope/.test(e.message));
});

test("restricted, non-exportable and purpose-less datasets are refused with every reason", () => {
  const { input } = setup({ classification: "restricted", exportable: false, purposes: ["product_analytics"] });
  try {
    prepareOffer(input);
    assert.fail("should refuse");
  } catch (e) {
    assert.ok(e instanceof ExportRefused);
    assert.equal(e.reasons.length, 3);
    assert.match(e.message, /not marked exportable/);
    assert.match(e.message, /restricted/);
    assert.match(e.message, /exchange_licensing/);
  }
});

test("a failed quality report blocks the offer; a passing one does not", () => {
  const { catalog, input } = setup();
  catalog.recordQuality("curated.x", failingReport);
  assert.throws(() => prepareOffer(input), /quality report failed/);
  catalog.recordQuality("curated.x", { ...failingReport, ok: true });
  assert.equal(prepareOffer(input).tenants, 1);
});

test("tenant without a policy, without export or without the exchange purpose is refused", () => {
  const { allow, input } = setup();
  const withRows = (t: string) => ({ ...input, rows: [...input.rows, { tenant: t, person: "z", kind: "a" }] });
  assert.throws(() => prepareOffer(withRows("ghost")), /tenant ghost has not allowed export/);
  allow("noexport", ["service_operation", "exchange_licensing"], false);
  assert.throws(() => prepareOffer(withRows("noexport")), /tenant noexport has not allowed export/);
  allow("nopurpose", ["service_operation"], true);
  assert.throws(() => prepareOffer(withRows("nopurpose")), /tenant nopurpose has not allowed export/);
});

test("refusal happens before any privacy budget is spent", () => {
  const { input } = setup({ exportable: false });
  assert.throws(() => prepareOffer(input), ExportRefused);
  assert.equal(input.budget.remaining("curated.x"), 2);
});

test("a second offer that exceeds the dataset budget throws and the first charge stands", () => {
  const { input } = setup();
  prepareOffer(input);
  prepareOffer(input);
  assert.throws(() => prepareOffer(input), /privacy budget exhausted/);
  assert.ok(Math.abs(input.budget.remaining("curated.x")) < 1e-9);
});

test("small groups are suppressed by the default threshold", () => {
  const { input } = setup();
  const rows = [...input.rows.slice(0, 20), ...Array.from({ length: 3 }, (_, n) => ({ tenant: "t1", person: `q${n}`, kind: "c" }))];
  const o = prepareOffer({ ...input, rows, groups: ["a", "b", "c"] });
  assert.ok(!("c" in o.counts));
});
