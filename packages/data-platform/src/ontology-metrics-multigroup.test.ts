// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type OntologyObject } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { defaultMetrics } from "./ontology-metrics.ts";

function file(id: string, media_type: string, size_bytes: number, folder_id = "f1"): OntologyObject {
  return { type: "File", id, tenant_id: "t1", readers: [], owner: "u1", classification: "internal", properties: { size_bytes, media_type, folder_id }, source_events: [], updated_at: "2026-12-28T00:00:00Z" };
}

test("group_by on several fields is deterministic, sums per group and honours where", () => {
  const schema = defaultRegistry();
  const o = new Ontology({ registry: schema });
  o.upsert(file("a", "image/png", 10));
  o.upsert(file("b", "image/png", 5));
  o.upsert(file("c", "text/plain", 7));
  o.upsert(file("d", "image/png", 100, "f2"));
  const metrics = defaultMetrics(schema);
  const v = { tenant_id: "t1", subject_id: "u1" };
  const r = metrics.compute(o, v, "storage_bytes", { group_by: ["media_type", "folder_id"] });
  assert.deepEqual(r.group_by, ["media_type", "folder_id"]);
  const again = metrics.compute(o, v, "storage_bytes", { group_by: ["media_type", "folder_id"] });
  assert.deepEqual(r.rows, again.rows);
  const png = r.rows.find((x) => x.group.media_type === "image/png" && x.group.folder_id === "f1");
  assert.equal(png?.value, 15);
  assert.equal(png?.count, 2);
  assert.equal(r.rows.reduce((n, x) => n + x.count, 0), 4);
  const narrowed = metrics.compute(o, v, "storage_bytes", { group_by: ["media_type"], where: [{ property: "media_type", op: "eq", value: "text/plain" }] });
  assert.deepEqual(narrowed.rows, [{ group: { media_type: "text/plain" }, value: 7, count: 1 }]);
});
