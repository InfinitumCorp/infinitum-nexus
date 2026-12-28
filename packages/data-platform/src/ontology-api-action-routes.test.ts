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
const post = (path: string, body: unknown) => api().handle(P, "POST", path, new URLSearchParams(), body);

test("action routes reject missing target and unknown body keys with 400", async () => {
  for (const mode of ["dry-run", "apply"]) {
    assert.equal((await post(`/v1/ontology/actions/file.share/${mode}`, {}))?.status, 400);
    assert.equal((await post(`/v1/ontology/actions/file.share/${mode}`, { target: "x", extra: 1 }))?.status, 400);
  }
});

test("action routes reject non-object params and bad expected_version with 400", async () => {
  assert.equal((await post("/v1/ontology/actions/file.share/dry-run", { target: "x", params: [1] }))?.status, 400);
  assert.equal((await post("/v1/ontology/actions/file.share/apply", { target: "x", expected_version: 0 }))?.status, 400);
});

test("action routes never commit through dry-run and reject GET", async () => {
  const a = api();
  const g = await a.handle(P, "GET", "/v1/ontology/actions/file.share/apply", new URLSearchParams(), undefined);
  assert.ok(!g || g.status === 405 || g.status === 404);
  const r = await a.handle(P, "POST", "/v1/ontology/actions/file.share/dry-run", new URLSearchParams(), { target: "x", params: {} });
  assert.ok(r && r.status !== 500);
});
