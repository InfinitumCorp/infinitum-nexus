// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { Catalog } from "./catalog.ts";
import { Lakehouse } from "./lakehouse.ts";
import { Ontology, type OntologyChange } from "./ontology.ts";
import { CURATED_FILE_CHECKS, Pipeline } from "./pipeline.ts";
import { MemoryObjectStore } from "./storage.ts";
import type { Envelope } from "./envelope.ts";

let n = 0;
const env = (over: Partial<Envelope> = {}): Envelope =>
  ({
    event_id: `e${++n}`,
    schema_version: "1",
    product: "cumulus-cloud",
    event_type: "file.uploaded",
    occurred_at: `2026-12-01T10:00:${String(n % 60).padStart(2, "0")}.000Z`,
    received_at: "2026-12-01T10:00:59.000Z",
    tenant_id: "t1",
    subject_id: "alice",
    object_id: "f1",
    purpose: "operations",
    policy_ref: "p1",
    classification: "internal",
    payload: { size_bytes: 100, media_type: "text/plain" },
    ...over,
  }) as unknown as Envelope;

async function setup(envs: Envelope[]) {
  const lakehouse = new Lakehouse(new MemoryObjectStore());
  const ontology = new Ontology();
  const catalog = new Catalog();
  const pipeline = new Pipeline(lakehouse, ontology, catalog);
  await lakehouse.appendRaw(envs.map((e) => ({ envelope: e, retentionDays: 30 })));
  return { lakehouse, ontology, catalog, pipeline };
}

test("upload creates a File object owned by the subject, an owns link and a curated row", async () => {
  const e = env();
  const { pipeline, ontology, lakehouse } = await setup([e]);
  const s = await pipeline.process([e]);
  assert.deepEqual(s, { normalized: 1, skipped: 0, objects_upserted: 1, objects_deleted: 0 });
  const f = ontology.raw("File", "f1", "t1")!;
  assert.equal(f.owner, "alice");
  assert.equal(f.properties.size_bytes, 100);
  assert.equal(f.properties.version, 1);
  const curated = await lakehouse.curatedFiles.scan(() => true);
  assert.equal(curated.length, 1);
  assert.equal(curated[0]!.file_id, "f1");
});

test("process is idempotent: replaying the same envelopes is skipped", async () => {
  const e = env();
  const { pipeline } = await setup([e]);
  await pipeline.process([e]);
  const again = await pipeline.process([e]);
  assert.equal(again.normalized, 0);
  assert.equal(again.skipped, 1);
});

test("envelopes absent from the raw zone are skipped and empty input is a no-op", async () => {
  const { pipeline } = await setup([]);
  assert.deepEqual(await pipeline.process([]), { normalized: 0, skipped: 0, objects_upserted: 0, objects_deleted: 0 });
  const s = await pipeline.process([env()]);
  assert.equal(s.skipped, 1);
  assert.equal(s.normalized, 0);
});

test("a non-owner cannot overwrite, share or delete another subject's file", async () => {
  const up = env();
  const evil = env({ subject_id: "mallory", payload: { size_bytes: 1 } });
  const share = env({ subject_id: "mallory", event_type: "file.shared", payload: { grantee_cid: "mallory" } });
  const del = env({ subject_id: "mallory", event_type: "file.deleted", payload: {} });
  const { pipeline, ontology } = await setup([up, evil, share, del]);
  await pipeline.process([up]);
  await pipeline.process([evil, share, del]);
  const f = ontology.raw("File", "f1", "t1")!;
  assert.equal(f.owner, "alice");
  assert.equal(f.properties.size_bytes, 100);
  assert.deepEqual(f.readers, []);
});

test("owner share and unshare update readers and keep the owner as reader", async () => {
  const up = env();
  const sh = env({ event_type: "file.shared", payload: { grantee_cid: "bob" } });
  const { pipeline, ontology } = await setup([up, sh]);
  await pipeline.process([up, sh]);
  assert.deepEqual(new Set(ontology.raw("File", "f1", "t1")!.readers), new Set(["bob", "alice"]));
  const un = env({ event_type: "file.unshared", payload: { grantee_cid: "bob" } });
  await (pipeline.lakehouse.appendRaw([{ envelope: un, retentionDays: 30 }]));
  await pipeline.process([un]);
  assert.deepEqual(ontology.raw("File", "f1", "t1")!.readers, ["alice"]);
});

test("file.deleted removes the object, purges zones and records deletions in the catalog", async () => {
  const up = env();
  const del = env({ event_type: "file.deleted", payload: {} });
  const { pipeline, ontology, catalog, lakehouse } = await setup([up, del]);
  catalog.register({ id: "raw.events", zone: "raw", table: "raw", description: "r", owners: ["o"], classification: "internal", purposes: [], glossary: {}, upstream: [], transformation_version: "v1", expires_after_days: null, exportable: false });
  await pipeline.process([up]);
  const s = await pipeline.process([del]);
  assert.equal(s.objects_deleted, 1);
  assert.equal(ontology.raw("File", "f1", "t1"), undefined);
  assert.equal((await lakehouse.curatedFiles.scan(() => true)).length, 0);
  assert.equal(catalog.get("raw.events")!.deletions.length, 1);
  assert.equal(catalog.get("raw.events")!.deletions[0]!.object_id, "f1");
});

test("non-cloud *.deleted events purge the object and cumulus-id events upsert accounts", async () => {
  const d = env({ product: "nexus", event_type: "doc.deleted", object_id: "d1", subject_id: null });
  const id = env({ product: "cumulus-id", event_type: "account.created", object_id: null, subject_id: "carol" });
  const { pipeline, ontology } = await setup([d, id]);
  const s = await pipeline.process([d, id]);
  assert.equal(s.objects_deleted, 1);
  assert.equal(s.objects_upserted, 1);
  const a = ontology.raw("Account", "carol", "t1")!;
  assert.deepEqual(a.readers, ["carol"]);
  assert.equal(a.classification, "confidential");
});

test("mirror receives ontology changes once per process call", async () => {
  const e = env();
  const { pipeline } = await setup([e]);
  const seen: OntologyChange[][] = [];
  pipeline.mirror = { apply: async (c) => void seen.push(c) };
  await pipeline.process([e]);
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.length > 0);
});

test("replay rebuilds the ontology from the raw zone", async () => {
  const a = env();
  const b = env({ object_id: "f2" });
  const { pipeline, ontology } = await setup([a, b]);
  const s = await pipeline.replay();
  assert.equal(s.normalized, 2);
  assert.ok(ontology.raw("File", "f2", "t1"));
});

test("curated file checks cover completeness, uniqueness and size range", () => {
  assert.deepEqual(CURATED_FILE_CHECKS.map((c) => c.kind).sort(), ["completeness", "completeness", "range", "uniqueness"]);
});

test("out-of-order envelopes are applied by occurred_at, so the newest upload wins", async () => {
  const older = env({ occurred_at: "2026-12-01T10:00:01.000Z", payload: { size_bytes: 10, media_type: "text/plain" } });
  const newer = env({ occurred_at: "2026-12-01T10:00:02.000Z", payload: { size_bytes: 20, media_type: "text/plain" } });
  const { pipeline, ontology } = await setup([older, newer]);
  const s = await pipeline.process([newer, older]);
  assert.equal(s.normalized, 2);
  const f = ontology.raw("File", "f1", "t1")!;
  assert.equal(f.properties.size_bytes, 20);
});
