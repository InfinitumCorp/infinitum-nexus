// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { createOntologyApi } from "./ontology-api.ts";
import { defaultCatalog } from "./catalog.ts";
import type { ActionPrincipal } from "./ontology-actions.ts";

const P: ActionPrincipal = { tenant_id: "t1", subject_id: "sub_alice" };

function api() {
  const ont = new Ontology({ registry: defaultRegistry({ clock: () => new Date("2026-12-20T09:00:00Z") }) });
  return createOntologyApi({ ontology: ont, catalog: defaultCatalog() } as never);
}

test("GET routes reject unknown query parameters with a 400 naming them", async () => {
  const a = api();
  for (const path of ["/v1/ontology/schema", "/v1/ontology/metrics", "/v1/ontology/tools", "/v1/ontology/actions"]) {
    const r = await a.handle(P, "GET", path, new URLSearchParams("bogus=1"), undefined);
    assert.equal(r?.status, 400, path);
    assert.match(JSON.stringify(r?.body), /bogus/);
  }
});

test("POST-only metric and action routes answer 405 to GET", async () => {
  const a = api();
  assert.equal((await a.handle(P, "GET", "/v1/ontology/metrics/storage_bytes", new URLSearchParams(), undefined))?.status, 405);
  assert.equal((await a.handle(P, "GET", "/v1/ontology/actions/file.rename/apply", new URLSearchParams(), undefined))?.status, 405);
});
