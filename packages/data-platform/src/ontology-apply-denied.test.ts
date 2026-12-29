// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { ActionAuditLog, ActionService, defaultActions } from "./ontology-actions.ts";

test("apply by a principal who cannot see the object is not_found (no existence leak), commits nothing and is audited", () => {
  const schema = defaultRegistry({ clock: () => new Date("2026-12-28T00:00:00Z") });
  const ont = new Ontology({ registry: schema });
  ont.upsert({ type: "File", id: "f1", tenant_id: "t1", readers: [], owner: "sub_alice", classification: "internal",
    properties: { size_bytes: 10, media_type: "image/png", version: 1, folder_id: "root" }, source_events: [], updated_at: "2026-12-28T00:00:00Z" });
  const audit = new ActionAuditLog();
  const svc = new ActionService({ actions: defaultActions(schema), ontology: ont, audit });
  const before = JSON.stringify(ont.raw("File", "f1", "t1"));
  const r = svc.apply({ tenant_id: "t1", subject_id: "sub_mallory" }, "file.move", "f1", { folder_id: "x" });
  assert.equal(r.committed, false);
  assert.equal(r.status, "not_found");
  assert.deepEqual(r.reasons, ["File:f1 not found"]);
  assert.equal(JSON.stringify(ont.raw("File", "f1", "t1")), before);
  assert.equal(audit.list().length, 1);
  assert.equal(audit.list()[0].outcome, "rejected");
  assert.deepEqual(audit.verify(), { ok: true });
});
