// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCatalog } from "./catalog.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { defaultMetrics } from "./ontology-metrics.ts";
import { FileObjectStore, MemoryObjectStore, PreconditionFailed } from "./storage.ts";
import { LineageError, LineageGraph, LineageStore, defaultLineage, lineageId } from "./ontology-lineage.ts";

function fixedClock(): () => Date {
  let t = Date.parse("2026-12-20T10:00:00Z");
  return () => new Date((t += 1000));
}

function platform(): LineageGraph {
  const schema = defaultRegistry({ clock: () => new Date("2026-12-20T09:00:00Z") });
  return defaultLineage({ catalog: defaultCatalog(), schema, metrics: defaultMetrics(schema) }, { clock: fixedClock() });
}

const ids = (xs: { node: { id: string } }[]) => xs.map((x) => x.node.id);

test("lineage nodes: fields need a container of the right kind; ids are stable", () => {
  const g = new LineageGraph({ clock: fixedClock() });
  const ds = g.addNode({ kind: "dataset", name: "raw.events" });
  assert.equal(ds.id, "dataset:raw.events");
  assert.equal(g.addNode({ kind: "column", name: "tenant_id", parent: ds.id }).id, "column:raw.events.tenant_id");
  assert.throws(() => g.addNode({ kind: "column", name: "x" }), LineageError);
  assert.throws(() => g.addNode({ kind: "property", name: "x", parent: ds.id }), /must belong to a object_type/);
  assert.throws(() => g.addNode({ kind: "metric", name: "m", parent: ds.id }), /cannot have a parent/);
  assert.throws(() => g.addNode({ kind: "nope" as never, name: "x" }), /unknown kind/);
  assert.throws(() => g.addNode({ kind: "metric", name: "bad name!" }), /invalid name/);
  // Re-registering is idempotent; changing metadata bumps updated_at and is audited.
  const again = g.addNode({ kind: "dataset", name: "raw.events" });
  assert.equal(again.updated_at, ds.updated_at);
  const changed = g.addNode({ kind: "dataset", name: "raw.events", owner: "data-platform" });
  assert.notEqual(changed.updated_at, ds.updated_at);
  assert.deepEqual(
    g.auditLog().map((a) => a.action),
    ["node_registered", "node_registered", "node_updated"],
  );
});

test("lineage edges: unknown nodes, self loops, sinks, sources and cycles are rejected", () => {
  const g = new LineageGraph({ clock: fixedClock() });
  const src = g.addNode({ kind: "source", name: "gw" }).id;
  const a = g.addNode({ kind: "dataset", name: "a" }).id;
  const b = g.addNode({ kind: "dataset", name: "b" }).id;
  const col = g.addNode({ kind: "column", name: "c", parent: a }).id;
  const agent = g.addNode({ kind: "agent", name: "nexus-assistant" }).id;
  g.addEdge({ from: src, to: a });
  g.addEdge({ from: a, to: b, via: "job@1" });
  assert.throws(() => g.addEdge({ from: a, to: "dataset:zzz" }), /unknown downstream/);
  assert.throws(() => g.addEdge({ from: a, to: a }), /cannot feed itself/);
  assert.throws(() => g.addEdge({ from: a, to: col }), /own container/);
  assert.throws(() => g.addEdge({ from: b, to: src }), /take no inputs/);
  g.addEdge({ from: b, to: agent });
  assert.throws(() => g.addEdge({ from: agent, to: a }), /sinks/);
  assert.throws(() => g.addEdge({ from: b, to: a }), /cycle/);
  // Re-recording the same edge keeps first_seen and refreshes last_seen.
  const first = g.edges().find((e) => e.from === a && e.to === b)!;
  const again = g.addEdge({ from: a, to: b, via: "job@1" });
  assert.equal(again.id, first.id);
  assert.equal(again.first_seen, first.first_seen);
  assert.ok(again.last_seen > first.last_seen);
  assert.equal(g.edges().length, 3);
  assert.equal(g.auditLog().at(-1)!.action, "edge_seen");
});

test("audit log is append-only: entries are frozen and copies cannot rewrite history", () => {
  const g = new LineageGraph({ clock: fixedClock() });
  g.addNode({ kind: "dataset", name: "a" });
  const log = g.auditLog() as unknown as { seq: number; target: string }[];
  assert.throws(() => {
    log[0]!.target = "dataset:forged";
  }, TypeError);
  log.pop();
  assert.equal(g.auditLog().length, 1);
  assert.equal(g.auditLog()[0]!.target, "dataset:a");
});

test("platform lineage is derived from the real catalog, schema and metrics", () => {
  const g = platform();
  for (const id of [
    "source:collection-gateway",
    "dataset:raw.events",
    "dataset:normalized.events",
    "dataset:curated.files",
    "column:normalized.events.p_size_bytes",
    "object_type:File",
    "property:File.size_bytes",
    "derived_attribute:File.size_mib",
    "metric:storage_bytes",
    "metric:avg_file_size_bytes",
    "transformation:pipeline.apply",
  ])
    assert.ok(g.node(id), id);
  const catalogEdge = g.edges().find((e) => e.from === "dataset:raw.events" && e.to === "dataset:normalized.events")!;
  assert.equal(catalogEdge.via, "normalize@1.0.0");
  assert.equal(catalogEdge.recorded_by, "catalog");
  assert.deepEqual(g.fieldsOf("object_type:File").map((n) => n.name).sort(), ["folder_id", "media_type", "size_bytes", "size_mib", "version"]);
  assert.equal(lineageId("property", "size_bytes", "object_type:File"), "property:File.size_bytes");
});

test("field-level impact: a payload column reaches exactly its property, curated column and metrics", () => {
  const g = platform();
  const report = g.impact("column:normalized.events.p_size_bytes");
  const byId = new Map(report.entries.map((e) => [e.node.id, e]));
  assert.equal(byId.get("property:File.size_bytes")!.depth, 1);
  assert.equal(byId.get("property:File.size_bytes")!.granularity, "field");
  assert.equal(byId.get("column:curated.files.size_bytes")!.granularity, "field");
  assert.equal(byId.get("derived_attribute:File.size_mib")!.granularity, "field");
  assert.equal(byId.get("metric:storage_bytes")!.granularity, "field");
  assert.deepEqual(byId.get("metric:avg_file_size_bytes")!.path, [
    "column:normalized.events.p_size_bytes",
    "property:File.size_bytes",
    "metric:storage_bytes",
    "metric:avg_file_size_bytes",
  ]);
  // The pipeline reads the whole dataset, so sibling File properties are reachable, but only coarsely.
  assert.equal(byId.get("property:File.media_type")!.granularity, "object");
  // Unrelated domains are never reported.
  assert.equal(byId.has("metric:workflow_failure_rate"), false);
  assert.equal(byId.has("metric:revenue_allocated_minor"), false);
  assert.ok(report.by_kind.metric!.includes("metric:file_count"));
});

test("object-level impact covers fields, and consumers/agents are listed", () => {
  const g = platform();
  g.addNode({ kind: "agent", name: "nexus-assistant", description: "Answers storage questions." });
  g.addNode({ kind: "consumer", name: "billing-dashboard" });
  g.addEdge({ from: "metric:avg_file_size_bytes", to: "agent:nexus-assistant" });
  g.addEdge({ from: "column:curated.files.size_bytes", to: "consumer:billing-dashboard", via: "billing@2" });

  const fromRaw = g.impact("dataset:raw.events");
  assert.deepEqual(fromRaw.consumers.sort(), ["agent:nexus-assistant", "consumer:billing-dashboard"]);
  assert.ok(ids(fromRaw.entries).includes("property:File.size_bytes"));

  // A Workflow property change touches workflow metrics only, not storage consumers.
  const wf = g.impact("property:Workflow.status");
  assert.deepEqual(wf.by_kind.metric!.sort(), ["metric:workflow_failure_rate", "metric:workflow_failures", "metric:workflow_runs"]);
  assert.deepEqual(wf.consumers, []);

  // Depth limit is enforced and validated.
  const shallow = g.downstream("dataset:raw.events", { max_depth: 1 });
  assert.ok(shallow.every((e) => e.depth === 1));
  assert.ok(ids(shallow).includes("dataset:normalized.events"));
  assert.throws(() => g.downstream("dataset:raw.events", { max_depth: 0 }), LineageError);
  assert.throws(() => g.impact("dataset:nope"), /unknown lineage node/);
});

test("upstream provenance: a metric traces back to the gateway", () => {
  const g = platform();
  const up = g.impact("metric:avg_file_size_bytes", { direction: "upstream" });
  for (const id of ["metric:storage_bytes", "metric:file_count", "property:File.size_bytes", "column:normalized.events.p_size_bytes", "dataset:raw.events", "source:collection-gateway"])
    assert.ok(ids(up.entries).includes(id), id);
  assert.deepEqual(up.consumers, []);
  const sizeCol = g.upstream("column:curated.files.size_bytes");
  assert.equal(sizeCol[0]!.depth, 1);
  assert.ok(ids(sizeCol).includes("property:File.size_bytes"));
});

test("snapshot round-trip preserves nodes, edges, timestamps and audit; tampering is detected", async () => {
  const g = platform();
  const snap = JSON.parse(JSON.stringify(g.toJSON()));
  const back = LineageGraph.fromJSON(snap);
  assert.deepEqual(back.nodes(), g.nodes());
  assert.deepEqual(back.edges(), g.edges());
  assert.deepEqual(back.auditLog(), g.auditLog());
  assert.deepEqual(ids(back.impact("dataset:raw.events").entries), ids(g.impact("dataset:raw.events").entries));

  const tampered = structuredClone(snap);
  tampered.edges.pop();
  assert.throws(() => LineageGraph.fromJSON(tampered), /checksum/);
  assert.throws(() => LineageGraph.fromJSON({ format: "other" }), /not a lineage snapshot/);

  const dir = await mkdtemp(join(tmpdir(), "lineage-"));
  try {
    const store = new LineageStore(new FileObjectStore(dir));
    await store.save(g);
    const loaded = await new LineageStore(new FileObjectStore(dir)).load();
    assert.deepEqual(loaded.edges(), g.edges());
    const path = join(dir, "ontology/lineage.json");
    await writeFile(path, (await readFile(path, "utf8")).replace("collection-gateway", "evil-gateway"));
    await assert.rejects(() => new LineageStore(new FileObjectStore(dir)).load(), LineageError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("lineage store uses compare-and-swap: a stale writer is refused", async () => {
  const mem = new MemoryObjectStore();
  const a = new LineageStore(mem);
  const b = new LineageStore(mem);
  const empty = await a.load();
  assert.equal(empty.nodes().length, 0);
  await b.load();
  await a.save(platform());
  await assert.rejects(() => b.save(platform()), PreconditionFailed);
});

test("lineageId builds kind:name and parent-qualified field ids", () => {
  assert.equal(lineageId("object_type", "Device"), "object_type:Device");
  assert.equal(lineageId("property", "id", "object_type:Device"), "property:Device.id");
});
