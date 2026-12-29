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
const call = (body: unknown) => api().handle(P, "POST", "/v1/ontology/tools/call", new URLSearchParams(), body);

test("tools/call rejects a missing name and unknown body keys with 400", async () => {
  assert.equal((await call({}))?.status, 400);
  assert.equal((await call({ name: "ontology.describe", extra: 1 }))?.status, 400);
});

test("tools/call answers 404 for an unknown tool and unknown action tool", async () => {
  assert.equal((await call({ name: "ontology.nope" }))?.status, 404);
  assert.equal((await call({ name: "ontology_action.does.not.exist" }))?.status, 404);
});

test("tools/call rejects non-object action arguments with 400", async () => {
  assert.equal((await call({ name: "ontology_action.file.share", arguments: [1] }))?.status, 400);
});
