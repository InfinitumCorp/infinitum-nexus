// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ontology, type ObjectType, type OntologyObject } from "./ontology.ts";
import { OntologySchemaError, defaultRegistry } from "./ontology-registry.ts";
import { FileObjectStore, MemoryObjectStore, PreconditionFailed } from "./storage.ts";
import { OntologyQueryError, OntologySnapshotStore, findObjects, findPaths, neighbours, restoreSnapshot, snapshotOf, traverse } from "./ontology-query.ts";

function obj(type: ObjectType, id: string, properties: OntologyObject["properties"] = {}, extra: Partial<OntologyObject> = {}): OntologyObject {
  return { type, id, tenant_id: "t1", readers: [], owner: "u1", classification: "internal", properties, source_events: [], updated_at: "2026-12-20T10:00:00Z", ...extra };
}

const u1 = { tenant_id: "t1", subject_id: "u1" };
const u2 = { tenant_id: "t1", subject_id: "u2" };
const t2 = { tenant_id: "t2", subject_id: "u1" };

function seeded(): Ontology {
  const o = new Ontology({ registry: defaultRegistry() });
  o.upsert(obj("Account", "u1", {}, { owner: null }));
  o.upsert(obj("Account", "u2", {}, { owner: null }));
  o.upsert(obj("Organization", "org", { name: "Infinitum" }, { owner: null }));
  o.upsert(obj("Source", "src", { product: "Cumulus" }, { owner: null }));
  o.upsert(obj("Dataset", "raw", { zone: "raw", row_count: 1000 }, { updated_at: "2026-12-20T09:00:00Z" }));
  o.upsert(obj("Dataset", "cur", { zone: "curated", row_count: 900 }, { updated_at: "2026-12-20T11:00:00Z" }));
  o.upsert(obj("Dataset", "srv", { zone: "serving", row_count: null }, { updated_at: "2026-12-20T12:00:00Z" }));
  o.upsert(obj("Dataset", "secret", { zone: "curated", row_count: 5 }, { owner: "u2", readers: ["u2"] }));
  o.upsert(obj("File", "f1", { size_bytes: 2048, media_type: "image/png" }));
  o.upsert(obj("File", "x", { size_bytes: 1 }, { tenant_id: "t2" }));
  o.link({ type: "member_of", from: "Account:u1", to: "Organization:org", tenant_id: "t1" });
  o.link({ type: "member_of", from: "Account:u2", to: "Organization:org", tenant_id: "t1" });
  o.link({ type: "derived_from", from: "Dataset:raw", to: "Source:src", tenant_id: "t1" });
  o.link({ type: "derived_from", from: "Dataset:cur", to: "Dataset:raw", tenant_id: "t1" });
  o.link({ type: "derived_from", from: "Dataset:srv", to: "Dataset:cur", tenant_id: "t1" });
  o.link({ type: "derived_from", from: "Dataset:srv", to: "Dataset:secret", tenant_id: "t1" });
  o.link({ type: "derived_from", from: "Dataset:secret", to: "Dataset:raw", tenant_id: "t1" });
  o.link({ type: "owns", from: "Account:u1", to: "Dataset:raw", tenant_id: "t1" });
  o.drainChanges();
  return o;
}

test("findObjects filters by typed properties, orders and pages over readable objects only", () => {
  const o = seeded();
  const r = findObjects(o, u1, { type: "Dataset", where: [{ property: "row_count", op: "gte", value: 900 }], orderBy: "-row_count" });
  assert.deepEqual(r.objects.map((x) => x.id), ["raw", "cur"]);
  assert.equal(r.total, 2);
  // u2 can read their own secret dataset; u1 cannot see it at all.
  assert.deepEqual(findObjects(o, u1, { type: "Dataset", where: [{ property: "zone", op: "eq", value: "curated" }] }).objects.map((x) => x.id), ["cur"]);
  assert.deepEqual(findObjects(o, u2, { type: "Dataset", where: [{ property: "zone", op: "eq", value: "curated" }] }).objects.map((x) => x.id), ["secret"]);
  // in / exists / contains, nulls last, paging.
  assert.deepEqual(findObjects(o, u1, { type: "Dataset", where: [{ property: "zone", op: "in", value: ["raw", "serving"] }], orderBy: "id" }).objects.map((x) => x.id), ["raw", "srv"]);
  assert.deepEqual(findObjects(o, u1, { type: "Dataset", where: [{ property: "row_count", op: "exists", value: false }] }).objects.map((x) => x.id), ["srv"]);
  assert.deepEqual(findObjects(o, u1, { where: [{ property: "media_type", op: "contains", value: "PNG" }] }).objects.map((x) => x.id), ["f1"]);
  assert.deepEqual(findObjects(o, u1, { type: "Dataset", orderBy: "row_count" }).objects.map((x) => x.id), ["cur", "raw", "srv"]);
  assert.deepEqual(findObjects(o, u1, { type: "Dataset", orderBy: "-updated_at", limit: 1, offset: 1 }).objects.map((x) => x.id), ["cur"]);
  // Tenant isolation.
  assert.deepEqual(findObjects(o, t2, {}).objects.map((x) => x.id), ["x"]);
});

test("findObjects rejects malformed queries", () => {
  const o = seeded();
  assert.throws(() => findObjects(o, u1, { type: "Nope" as ObjectType }), OntologyQueryError);
  assert.throws(() => findObjects(o, u1, { where: [{ property: "zone", op: "like" as never, value: "x" }] }), OntologyQueryError);
  assert.throws(() => findObjects(o, u1, { where: [{ property: "zone", op: "in", value: "raw" }] }), OntologyQueryError);
  assert.throws(() => findObjects(o, u1, { where: [{ property: "row_count", op: "gt", value: null }] }), OntologyQueryError);
  // Range ops never match across value kinds.
  assert.equal(findObjects(o, u1, { type: "Dataset", where: [{ property: "row_count", op: "gt", value: "1" }] }).total, 0);
});

test("neighbours follow direction and link type, and hide unreadable far ends", () => {
  const o = seeded();
  const out = neighbours(o, u1, "Dataset:srv", { direction: "out" });
  assert.deepEqual(out.map((n) => n.object.id), ["cur"]); // secret is hidden from u1
  assert.deepEqual(neighbours(o, u2, "Dataset:srv", { direction: "out" }).length, 0); // u2 cannot read srv itself
  const inbound = neighbours(o, u1, "Organization:org", { linkTypes: ["member_of"], direction: "in" });
  assert.deepEqual(inbound.map((n) => [n.object.id, n.direction]), [["u1", "in"], ["u2", "in"]]);
  assert.deepEqual(neighbours(o, u1, "Dataset:raw", { linkTypes: ["owns"] }).map((n) => n.object.id), ["u1"]);
  assert.throws(() => neighbours(o, u1, "Dataset:raw", { linkTypes: ["nope" as never] }), OntologyQueryError);
  assert.throws(() => neighbours(o, u1, "bogus"), OntologyQueryError);
  assert.deepEqual(neighbours(o, t2, "Dataset:raw"), []);
});

test("traverse expands breadth-first up to the depth limit", () => {
  const o = seeded();
  const hits = traverse(o, u1, "Dataset:srv", 3, { direction: "out", linkTypes: ["derived_from"] });
  assert.deepEqual(hits.map((h) => [h.object.id, h.depth]), [["cur", 1], ["raw", 2], ["src", 3]]);
  assert.deepEqual(traverse(o, u1, "Dataset:srv", 1, { direction: "out" }).map((h) => h.object.id), ["cur"]);
  // u2 cannot see srv, so traversal from it yields nothing even though links exist.
  assert.deepEqual(traverse(o, u2, "Dataset:srv", 3), []);
  assert.throws(() => traverse(o, u1, "Dataset:srv", 0), OntologyQueryError);
  assert.throws(() => traverse(o, u1, "Dataset:srv", 99), OntologyQueryError);
  assert.equal(traverse(o, u1, "Dataset:srv", 6, { limit: 2 }).length, 2);
});

test("findPaths lists simple multi-hop paths shortest first and never routes through hidden objects", () => {
  const o = seeded();
  const owner = { tenant_id: "t1", subject_id: "u1" };
  const paths = findPaths(o, owner, "Dataset:srv", "Source:src", 4, { direction: "out" });
  assert.deepEqual(paths.map((p) => p.refs), [["Dataset:srv", "Dataset:cur", "Dataset:raw", "Source:src"]]);
  assert.deepEqual(paths[0]!.steps.map((s) => s.link.type), ["derived_from", "derived_from", "derived_from"]);
  assert.deepEqual(findPaths(o, owner, "Dataset:srv", "Source:src", 2, { direction: "out" }), []);
  // Undirected: u1 and u2 connect through their organisation.
  const viaOrg = findPaths(o, owner, "Account:u1", "Account:u2", 2);
  assert.deepEqual(viaOrg.map((p) => p.refs), [["Account:u1", "Organization:org", "Account:u2"]]);
  assert.deepEqual(viaOrg[0]!.steps.map((s) => s.direction), ["out", "in"]);
  assert.deepEqual(findPaths(o, owner, "Account:u1", "Account:u1", 3), []);
  assert.equal(findPaths(o, owner, "Dataset:srv", "Source:src", 6, { maxPaths: 1 }).length, 1);
});

test("snapshot round-trips objects and links through JSON with a verified checksum", () => {
  const o = seeded();
  const snap = snapshotOf(o, new Date("2026-12-20T12:00:00Z"));
  const back = restoreSnapshot(JSON.parse(JSON.stringify(snap)), { registry: defaultRegistry() });
  assert.deepEqual(back.toJSON(), o.toJSON());
  assert.deepEqual(back.drainChanges(), []);
  assert.deepEqual(findPaths(back, u1, "Dataset:srv", "Source:src", 4, { direction: "out" }).length, 1);

  const tampered = JSON.parse(JSON.stringify(snap));
  tampered.objects[0].properties.name = "evil";
  assert.throws(() => restoreSnapshot(tampered), /checksum/);
  assert.throws(() => restoreSnapshot({ ...snap, format: "other" }), OntologyQueryError);
  const bad = JSON.parse(JSON.stringify(snap));
  bad.links.push({ type: "owns", from: "nope", to: "Dataset:raw", tenant_id: "t1" });
  assert.throws(() => restoreSnapshot(bad), OntologyQueryError);
});

test("restore re-validates against the governed schema", () => {
  const o = new Ontology();
  o.upsert(obj("Workflow", "w1", { status: "exploded" }));
  const snap = snapshotOf(o);
  assert.ok(restoreSnapshot(snap)); // without a registry it loads as before
  assert.throws(() => restoreSnapshot(snap, { registry: defaultRegistry() }), OntologySchemaError);
});

test("OntologySnapshotStore persists to the filesystem store and loads it back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ontology-"));
  try {
    const store = new FileObjectStore(dir);
    const snaps = new OntologySnapshotStore(store);
    assert.equal((await snaps.load()).all("t1").length, 0);
    const o = seeded();
    await snaps.save(o);
    const loaded = await new OntologySnapshotStore(new FileObjectStore(dir)).load({ registry: defaultRegistry() });
    assert.deepEqual(loaded.toJSON(), o.toJSON());
    assert.deepEqual(findObjects(loaded, u1, { type: "Dataset", where: [{ property: "zone", op: "eq", value: "raw" }] }).objects.map((x) => x.id), ["raw"]);

    const path = join(dir, "ontology", "snapshot.json");
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace('"Infinitum"', '"Evil"'));
    await assert.rejects(new OntologySnapshotStore(new FileObjectStore(dir)).load(), /checksum/);
    await writeFile(path, "{not json");
    await assert.rejects(new OntologySnapshotStore(new FileObjectStore(dir)).load(), /not valid JSON/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("OntologySnapshotStore uses compare-and-swap so concurrent writers cannot overwrite each other", async () => {
  const mem = new MemoryObjectStore();
  const a = new OntologySnapshotStore(mem);
  const b = new OntologySnapshotStore(mem);
  const oa = await a.load();
  const ob = await b.load();
  oa.upsert(obj("File", "from-a"));
  ob.upsert(obj("File", "from-b"));
  await a.save(oa);
  await assert.rejects(b.save(ob), PreconditionFailed);
  // After reloading, b sees a's write and can save on top of it.
  const fresh = await b.load();
  fresh.upsert(obj("File", "from-b"));
  await b.save(fresh);
  await a.load();
  assert.deepEqual((await a.load()).all("t1").map((x) => x.id).sort(), ["from-a", "from-b"]);
  // Consecutive saves from the same store keep working.
  await b.save(fresh);
  await b.save(fresh);
});

test("traversal is cycle-safe, enforces depth bounds and caps path counts", () => {
  const o = seeded();
  // Introduce a cycle raw -> srv (derived_from) on top of srv -> cur -> raw.
  o.link({ type: "derived_from", from: "Dataset:raw", to: "Dataset:srv", tenant_id: "t1" });
  const hits = traverse(o, u1, "Dataset:raw", 6);
  const refs = hits.map((h) => h.ref ?? `${h.object.type}:${h.object.id}`);
  assert.equal(new Set(refs).size, refs.length, "each object is reported once despite the cycle");
  assert.ok(!refs.includes("Dataset:raw"), "the start object is not revisited");
  for (const bad of [0, -1, 7, 1.5]) {
    assert.throws(() => traverse(o, u1, "Dataset:raw", bad), OntologyQueryError);
    assert.throws(() => findPaths(o, u1, "Dataset:raw", "Dataset:srv", bad), OntologyQueryError);
  }
  const paths = findPaths(o, u1, "Dataset:raw", "Dataset:srv", 6, { maxPaths: 1 });
  assert.equal(paths.length, 1);
});
