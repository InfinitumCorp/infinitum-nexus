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
const get = (q: string) => api().handle(P, "GET", "/v1/ontology/lineage/impact", new URLSearchParams(q), undefined);

test("lineage impact requires a node", async () => {
  assert.equal((await get(""))?.status, 400);
});

test("lineage impact rejects a bad direction and out-of-range max_depth", async () => {
  assert.equal((await get("node=x&direction=sideways"))?.status, 400);
  assert.equal((await get("node=x&max_depth=0"))?.status, 400);
  assert.equal((await get("node=x&max_depth=65"))?.status, 400);
});

test("lineage impact answers 404 for an unknown node", async () => {
  const r = await get("node=column:nope.nothing.here");
  assert.equal(r?.status, 404);
  assert.match(JSON.stringify(r?.body), /unknown lineage node/);
});
