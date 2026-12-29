// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { createOntologyApi } from "./ontology-api.ts";
import { defaultCatalog } from "./catalog.ts";
import type { ActionPrincipal } from "./ontology-actions.ts";

function api() {
  const ont = new Ontology({ registry: defaultRegistry({ clock: () => new Date("2026-12-20T09:00:00Z") }) });
  return createOntologyApi({ ontology: ont, catalog: defaultCatalog() } as never);
}
const get = (a: ReturnType<typeof api>, p: ActionPrincipal, q = "") => a.handle(p, "GET", "/v1/ontology/audit", new URLSearchParams(q), undefined);

test("audit route is role-gated: no roles and non-audit roles get 403", async () => {
  const a = api();
  assert.equal((await get(a, { tenant_id: "t1", subject_id: "s" }))?.status, 403);
  assert.equal((await get(a, { tenant_id: "t1", subject_id: "s", roles: ["member"] }))?.status, 403);
});

test("audit route serves an empty verified chain to an auditor and rejects unknown query keys", async () => {
  const a = api();
  const p: ActionPrincipal = { tenant_id: "t1", subject_id: "s", roles: ["auditor"] };
  const ok = await get(a, p);
  assert.equal(ok?.status, 200);
  const body = ok?.body as { entries: unknown[]; chain: unknown };
  assert.deepEqual(body.entries, []);
  assert.ok(body.chain);
  assert.equal((await get(a, p, "bogus=1"))?.status, 400);
});
