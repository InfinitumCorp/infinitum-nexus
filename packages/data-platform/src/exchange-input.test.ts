// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { Catalog } from "./catalog.ts";
import { ExportRefused, prepareOffer } from "./exchange.ts";
import { MemoryTenancy, PolicyService } from "./policy.ts";
import { PrivacyBudget } from "./privacy.ts";

function input(over: Record<string, unknown> = {}) {
  const catalog = new Catalog();
  catalog.register({
    id: "curated.x", zone: "curated", table: "curated/x", description: "d", owners: ["o"],
    classification: "internal", purposes: ["product_analytics", "exchange_licensing"], glossary: {},
    upstream: [], transformation_version: "x@1", expires_after_days: 30, exportable: true,
  });
  const policy = new PolicyService(new MemoryTenancy());
  policy.put({ id: "p1", tenant_id: "t1", product: "cumulus-cloud", purposes: ["service_operation", "exchange_licensing"], exportAllowed: true, sourceRights: "first_party" });
  const rows = Array.from({ length: 40 }, (_, n) => ({ tenant: "t1", person: `p${n}`, kind: n % 2 ? "a" : "b" }));
  return {
    catalog, policy, budget: new PrivacyBudget(2), datasetId: "curated.x", product: "cumulus-cloud", title: "X",
    rows, tenantColumn: "tenant", personColumn: "person", groupColumn: "kind", groups: ["a", "b"],
    epsilon: 1, licenseTerms: "CDAT-1y", priceUsd: 50, noise: () => 0, ...over,
  } as Parameters<typeof prepareOffer>[0];
}

test("negative, NaN and infinite prices are refused before any budget is charged", () => {
  for (const priceUsd of [-1, NaN, Infinity]) {
    const i = input({ priceUsd });
    assert.throws(() => prepareOffer(i), (e: unknown) => e instanceof ExportRefused && /priceUsd/.test(e.message));
    assert.equal(prepareOffer({ ...i, priceUsd: 0 }).priceUsd, 0);
  }
});

test("blank license terms and title are refused", () => {
  assert.throws(() => prepareOffer(input({ licenseTerms: "  " })), /licenseTerms/);
  assert.throws(() => prepareOffer(input({ title: "" })), /title/);
});
