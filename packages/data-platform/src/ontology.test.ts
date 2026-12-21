// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type OntologyObject, type Viewer } from "./ontology.ts";

function obj(over: Partial<OntologyObject> = {}): OntologyObject {
  return {
    type: "File",
    id: "f1",
    tenant_id: "t1",
    readers: [],
    owner: "alice",
    classification: "internal" as OntologyObject["classification"],
    properties: { name: "Quarterly Report" },
    source_events: ["e1"],
    updated_at: "2026-12-20T10:00:00Z",
    ...over,
  };
}
const alice: Viewer = { tenant_id: "t1", subject_id: "alice" };
const bob: Viewer = { tenant_id: "t1", subject_id: "bob" };
const otherTenant: Viewer = { tenant_id: "t2", subject_id: "alice" };

test("access follows owner and readers, never crosses tenants", () => {
  const o = new Ontology();
  o.upsert(obj({ readers: ["bob"] }));
  assert.ok(o.get(alice, "File", "f1"));
  assert.ok(o.get(bob, "File", "f1"));
  assert.equal(o.get({ tenant_id: "t1", subject_id: "eve" }, "File", "f1"), undefined);
  assert.equal(o.get(otherTenant, "File", "f1"), undefined);
});

test("empty readers: owned objects are owner-only, ownerless objects are tenant-wide", () => {
  const o = new Ontology();
  o.upsert(obj());
  o.upsert(obj({ id: "f2", owner: null }));
  assert.equal(o.get(bob, "File", "f1"), undefined);
  assert.ok(o.get(bob, "File", "f2"));
});

test("upsert merges properties and source events, and journals the change", () => {
  const o = new Ontology();
  o.upsert(obj());
  const m = o.upsert(obj({ properties: { size: 3 }, source_events: ["e1", "e2"] }));
  assert.deepEqual(m.properties, { name: "Quarterly Report", size: 3 });
  assert.deepEqual(m.source_events, ["e1", "e2"]);
  assert.equal(o.drainChanges().length, 2);
  assert.equal(o.drainChanges().length, 0);
});

test("search requires every term, respects permissions, type filter and limit", () => {
  const o = new Ontology();
  o.upsert(obj());
  o.upsert(obj({ id: "f2", owner: "bob", properties: { name: "Quarterly Budget" }, updated_at: "2026-12-20T11:00:00Z" }));
  assert.deepEqual(o.search(alice, "quarterly report").map((x) => x.id), ["f1"]);
  assert.deepEqual(o.search(alice, "quarterly").map((x) => x.id), ["f1"]);
  assert.deepEqual(o.search(bob, "quarterly").map((x) => x.id), ["f2"]);
  assert.deepEqual(o.search(alice, "quarterly", { type: "Dataset" }), []);
  assert.deepEqual(o.search(alice, "   "), []);
  assert.deepEqual(o.search(alice, "quarterly", { limit: -1 }), []);
  assert.deepEqual(o.search(alice, "quarterly", { limit: NaN }).map((x) => x.id), ["f1"]);
  o.upsert(obj({ id: "f3", properties: { name: "Quarterly Plan" }, updated_at: "2026-12-20T12:00:00Z" }));
  assert.deepEqual(o.search(alice, "quarterly", { limit: 1 }).map((x) => x.id), ["f3"]);
});

test("reindexing on update drops stale tokens", () => {
  const o = new Ontology();
  o.upsert(obj({ properties: { name: "alpha" } }));
  // merge keeps old properties, so replace the value for the same key
  o.upsert(obj({ properties: { name: "beta" } }));
  assert.deepEqual(o.search(alice, "alpha"), []);
  assert.equal(o.search(alice, "beta").length, 1);
});

test("links are deduplicated, permission-gated, and removed with the object", () => {
  const o = new Ontology();
  o.upsert(obj());
  const l = { type: "owns" as const, from: "Account:alice", to: "File:f1", tenant_id: "t1" };
  o.link(l);
  o.link({ ...l });
  assert.equal(o.linksOf(alice, "File", "f1").length, 1);
  assert.deepEqual(o.linksOf(bob, "File", "f1"), []);
  assert.equal(o.delete("File", "f1", "t1"), true);
  assert.equal(o.delete("File", "f1", "t1"), false);
  assert.deepEqual(o.allLinks("t1"), []);
  assert.equal(o.indexSize(), 0);
  assert.deepEqual(o.search(alice, "quarterly"), []);
  const ops = o.drainChanges().map((c) => c.op);
  assert.deepEqual(ops, ["upsert", "link", "unlink", "delete"]);
});

test("toJSON/fromJSON round-trips, with an empty journal and tenants listed", () => {
  const o = new Ontology();
  o.upsert(obj());
  o.upsert(obj({ id: "d1", type: "Dataset", tenant_id: "t2", owner: null }));
  o.link({ type: "owns", from: "Account:alice", to: "File:f1", tenant_id: "t1" });
  const copy = Ontology.fromJSON(o.toJSON());
  assert.deepEqual(copy.toJSON(), o.toJSON());
  assert.deepEqual(copy.tenants(), ["t1", "t2"]);
  assert.equal(copy.drainChanges().length, 0);
  assert.ok(copy.get(alice, "File", "f1"));
});
