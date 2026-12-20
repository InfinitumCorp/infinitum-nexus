// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ontology, type OntologyObject } from "./ontology.ts";
import { OntologyRegistry, OntologySchemaError, defaultRegistry, type ObjectTypeSpec } from "./ontology-registry.ts";

const fixedClock = () => {
  let t = Date.parse("2026-12-20T10:00:00Z");
  return () => new Date((t += 1000));
};

function file(id: string, props: OntologyObject["properties"] = {}, extra: Partial<OntologyObject> = {}): OntologyObject {
  return {
    type: "File",
    id,
    tenant_id: "t1",
    readers: [],
    owner: "u1",
    classification: "internal",
    properties: props,
    source_events: [],
    updated_at: "2026-12-20T10:00:00Z",
    ...extra,
  };
}

const datasetSpec: ObjectTypeSpec = {
  name: "Dataset",
  description: "A curated table.",
  primary_key: "id",
  properties: [
    { name: "zone", kind: "enum", values: ["raw", "curated"], required: true },
    { name: "row_count", kind: "integer", nullable: true },
  ],
  tags: { domain: "lakehouse" },
};

test("registry rejects invalid object type specs with every problem listed", () => {
  const r = new OntologyRegistry();
  assert.throws(
    () =>
      r.registerObjectType({
        name: "Spaceship" as never,
        description: "",
        primary_key: "serial",
        properties: [
          { name: "Bad Name", kind: "string" },
          { name: "x", kind: "float" as never },
          { name: "x", kind: "string" },
          { name: "e", kind: "enum" },
        ],
      }),
    (e: unknown) => {
      assert.ok(e instanceof OntologySchemaError);
      const p = e.problems.join("\n");
      for (const s of ["unknown object type", "description is required", "name must match", "unknown kind", "declared twice", "enum needs values", "primary_key"]) assert.match(p, new RegExp(s));
      return true;
    },
  );
  assert.equal(r.objectTypes().length, 0);
});

test("re-registering bumps the version only on change and records history", () => {
  const r = new OntologyRegistry({ clock: fixedClock() });
  assert.equal(r.registerObjectType(datasetSpec).version, 1);
  assert.equal(r.registerObjectType(structuredClone(datasetSpec)).version, 1, "identical spec keeps its version");
  const v2 = r.registerObjectType({ ...datasetSpec, properties: [...datasetSpec.properties, { name: "owner_team", kind: "string" }] });
  assert.equal(v2.version, 2);
  assert.equal(v2.registered_at, r.history()[0]!.at);
  const h = r.history();
  assert.equal(h.length, 2);
  assert.deepEqual([h[1]!.from_version, h[1]!.to_version, h[1]!.breaking], [1, 2, false]);
  assert.deepEqual(h[1]!.changes, ["+property owner_team"]);
});

test("breaking schema changes are refused unless allowed, and recorded as breaking", () => {
  const r = new OntologyRegistry();
  r.registerObjectType(datasetSpec);
  const removed = { ...datasetSpec, properties: [datasetSpec.properties[0]!] };
  assert.throws(() => r.registerObjectType(removed), /row_count removed/);
  assert.throws(() => r.registerObjectType({ ...datasetSpec, properties: [datasetSpec.properties[0]!, { name: "row_count", kind: "string", nullable: true }] }), /kind integer -> string/);
  assert.throws(() => r.registerObjectType({ ...datasetSpec, properties: [{ name: "zone", kind: "enum", values: ["raw"], required: true }, datasetSpec.properties[1]!] }), /lost enum values/);
  assert.equal(r.objectType("Dataset")!.version, 1, "refused changes leave the definition alone");
  const v2 = r.registerObjectType(removed, { allowBreaking: true });
  assert.equal(v2.version, 2);
  assert.equal(r.history().at(-1)!.breaking, true);
});

test("returned definitions cannot be mutated from outside", () => {
  const r = new OntologyRegistry();
  const d = r.registerObjectType(datasetSpec);
  d.properties.push({ name: "hack", kind: "string" });
  d.version = 99;
  assert.equal(r.objectType("Dataset")!.properties.length, 2);
  assert.equal(r.objectType("Dataset")!.version, 1);
});

test("objects are validated against their type on write", () => {
  const r = defaultRegistry();
  const o = new Ontology({ registry: r });
  o.upsert(file("f1", { size_bytes: 10, version: 1, media_type: null }));
  assert.throws(() => o.upsert(file("f2", { size_bytes: 1.5 })), /size_bytes must be an integer/);
  assert.throws(() => o.upsert(file("f3", { version: "two" })), /version must be an integer/);
  assert.throws(() => o.upsert(file("f4", {}, { updated_at: "yesterday" })), /updated_at/);
  assert.throws(
    () => o.upsert({ ...file("d1"), type: "Dataset", properties: { zone: "lava" } }),
    /zone must be one of raw, curated, serving/,
  );
  assert.equal(o.all("t1").length, 1, "invalid objects are not stored");
  assert.equal(o.drainChanges().length, 1, "invalid objects are not journaled");
  // A merge that produces an invalid object is refused too, and the stored copy is kept.
  assert.throws(() => o.upsert(file("f1", { size_bytes: -0.5 })), OntologySchemaError);
  assert.equal(o.raw("File", "f1", "t1")!.properties.size_bytes, 10);
});

test("strict types reject undeclared properties; property primary keys must match the id", () => {
  const r = new OntologyRegistry();
  r.registerObjectType({
    name: "Device",
    description: "A device.",
    primary_key: "serial",
    strict: true,
    properties: [{ name: "serial", kind: "string", required: true }, { name: "platform", kind: "string" }],
  });
  const dev = (id: string, properties: OntologyObject["properties"]): OntologyObject => ({ ...file(id), type: "Device", properties });
  assert.deepEqual(r.validateObject(dev("s1", { serial: "s1", platform: "ios" })), []);
  assert.deepEqual(r.validateObject(dev("s1", { serial: "s2" })), ["primary key serial must equal id"]);
  assert.deepEqual(r.validateObject(dev("s1", { platform: "ios" })), ["serial is required"]);
  assert.deepEqual(r.validateObject(dev("s1", { serial: "s1", colour: "grey" })), ["colour is not a declared property of Device"]);
  assert.deepEqual(r.validateObject({ ...file("x"), type: "Product" }), ["object type Product is not registered"]);
});

test("link types check endpoint types and cardinality", () => {
  const r = defaultRegistry();
  const o = new Ontology({ registry: r });
  for (const id of ["f1", "f2"]) o.upsert(file(id));
  // owns is one_to_many: an account owns many files, a file has one owner.
  o.link({ type: "owns", from: "Account:u1", to: "File:f1", tenant_id: "t1" });
  o.link({ type: "owns", from: "Account:u1", to: "File:f2", tenant_id: "t1" });
  o.link({ type: "owns", from: "Account:u1", to: "File:f1", tenant_id: "t1" }); // duplicate is a no-op
  assert.throws(() => o.link({ type: "owns", from: "Account:u2", to: "File:f1", tenant_id: "t1" }), /already has an incoming owns link/);
  // Another tenant's links do not count.
  o.link({ type: "owns", from: "Account:u2", to: "File:f1", tenant_id: "t2" });
  // licensed_by is many_to_one: a file has one licence.
  o.link({ type: "licensed_by", from: "File:f1", to: "License:cc-by", tenant_id: "t1" });
  assert.throws(() => o.link({ type: "licensed_by", from: "File:f1", to: "License:mit", tenant_id: "t1" }), /already has a licensed_by link/);
  o.link({ type: "licensed_by", from: "File:f2", to: "License:cc-by", tenant_id: "t1" });
  // Wrong endpoint types and malformed refs.
  assert.throws(() => o.link({ type: "shared_with", from: "Account:u1", to: "File:f1", tenant_id: "t1" }), /cannot start at Account.*cannot end at File/s);
  assert.throws(() => o.link({ type: "member_of", from: "u1", to: "Organization:o1", tenant_id: "t1" }), /must be "Type:id"/);
  assert.equal(o.linksOf({ tenant_id: "t1", subject_id: "u1" }, "File", "f1").length, 2);
});

test("one_to_one and undirected link types", () => {
  const r = new OntologyRegistry();
  r.registerObjectType({ name: "Account", description: "a", primary_key: "id", properties: [] });
  r.registerLinkType({ name: "member_of", description: "peer", from: ["Account"], to: ["Account"], cardinality: "one_to_one", directed: false });
  const L = (from: string, to: string) => ({ type: "member_of" as const, from, to, tenant_id: "t" });
  const existing = [L("Account:a", "Account:b")];
  assert.deepEqual(r.validateLink(L("Account:b", "Account:a"), existing), [], "reverse of an undirected link is the same link");
  assert.match(r.validateLink(L("Account:b", "Account:c"), existing).join(), /Account:b already has/);
  assert.match(r.validateLink(L("Account:c", "Account:a"), existing).join(), /Account:a already has an incoming/);
  assert.throws(
    () => r.registerLinkType({ name: "owns", description: "x", from: ["Account"], to: ["Account"], cardinality: "one_to_many", directed: false }),
    /asymmetric cardinality/,
  );
  assert.throws(() => r.registerLinkType({ name: "owns", description: "x", from: ["Account"], to: ["File"], cardinality: "many_to_many" }), /File" is not a registered object type/);
});

test("tightening a link cardinality is breaking; loosening is not", () => {
  const r = defaultRegistry();
  const owns = r.linkType("owns")!;
  const { version, registered_at, updated_at, ...spec } = owns;
  assert.equal(r.registerLinkType({ ...spec, cardinality: "many_to_many" }).version, version + 1);
  assert.throws(() => r.registerLinkType({ ...spec, cardinality: "one_to_one" }), /cardinality tightened/);
  assert.throws(() => r.registerLinkType({ ...spec, cardinality: "many_to_many", from: ["Account"] }), /from no longer allows Organization/);
});

test("deprecated types refuse new writes and keep their history", () => {
  const r = defaultRegistry();
  const o = new Ontology({ registry: r });
  o.upsert({ ...file("w1"), type: "Workflow", properties: { status: "running" } });
  const d = r.deprecateObjectType("Workflow", "replaced by pipeline runs", "Dataset");
  assert.equal(d.deprecated!.replaced_by, "Dataset");
  assert.throws(() => o.upsert({ ...file("w2"), type: "Workflow", properties: {} }), /deprecated: replaced by pipeline runs/);
  assert.throws(() => r.deprecateObjectType("Workflow", " "), /reason is required/);
  assert.equal(r.history().at(-1)!.changes[0], "deprecated: replaced by pipeline runs");
});

test("registry round-trips through JSON and re-validates what it loads", () => {
  const r = defaultRegistry({ clock: fixedClock() });
  r.registerObjectType({ ...datasetSpec, properties: [{ name: "zone", kind: "enum", values: ["raw", "curated", "serving"] }, { name: "row_count", kind: "integer", nullable: true }, { name: "rows_ok", kind: "boolean" }] });
  r.deprecateObjectType("License", "moved to policy records");
  const json = JSON.parse(JSON.stringify(r));
  const back = OntologyRegistry.fromJSON(json);
  assert.deepEqual(back.toJSON(), r.toJSON());
  assert.equal(back.objectType("Dataset")!.version, 2);
  assert.ok(back.objectType("License")!.deprecated);
  // The loaded registry keeps validating and versioning.
  assert.equal(back.registerObjectType({ ...datasetSpec, description: "Changed.", properties: back.objectType("Dataset")!.properties }).version, 3);
  assert.throws(() => OntologyRegistry.fromJSON({ ...json, format: "v0" }), /unknown format/);
  const bad = structuredClone(json);
  bad.link_types[0].from = ["Spaceship"];
  assert.throws(() => OntologyRegistry.fromJSON(bad), /invalid stored link type owns/);
  const badVersion = structuredClone(json);
  badVersion.object_types[0].version = 0;
  assert.throws(() => OntologyRegistry.fromJSON(badVersion), /version must be a positive integer/);
});

test("the default registry accepts what the pipeline writes today", () => {
  const r = defaultRegistry();
  const o = new Ontology({ registry: r });
  // Same shapes as Pipeline.account() and Pipeline.applyFileEvent().
  o.upsert({ ...file("u1"), type: "Account", readers: ["u1"], classification: "confidential", properties: {} });
  o.upsert(file("f1", { size_bytes: null, version: 1 }));
  o.upsert(file("f1", { size_bytes: 2048, media_type: "image/png", version: 2, folder_id: "root" }));
  o.link({ type: "owns", from: "Account:u1", to: "File:f1", tenant_id: "t1" });
  o.link({ type: "shared_with", from: "File:f1", to: "Account:u2", tenant_id: "t1" });
  o.link({ type: "shared_with", from: "File:f1", to: "Account:u3", tenant_id: "t1" });
  assert.equal(o.all("t1").length, 2);
});

test("an ontology without a registry keeps its old, unvalidated behaviour", () => {
  const o = new Ontology();
  assert.equal(o.registry, undefined);
  o.upsert(file("f1", { size_bytes: 1.5, anything: "goes" }));
  o.link({ type: "owns", from: "Account:a", to: "File:f1", tenant_id: "t1" });
  o.link({ type: "owns", from: "Account:b", to: "File:f1", tenant_id: "t1" });
  assert.equal(o.all("t1").length, 1);
});
