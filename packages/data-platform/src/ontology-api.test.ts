// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { defaultCatalog } from "./catalog.ts";
import { Ontology, type OntologyObject } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { defaultMetrics } from "./ontology-metrics.ts";
import { defaultLineage } from "./ontology-lineage.ts";
import { OntologySnapshotStore } from "./ontology-query.ts";
import { ActionAuditLog, ActionAuditStore, ActionService, defaultActions, type ActionPrincipal } from "./ontology-actions.ts";
import { createOntologyApi, OntologyApi, type ApiResponse } from "./ontology-api.ts";
import { MemoryObjectStore } from "./storage.ts";
import { createHttpServer } from "./http.ts";
import { signedHeaders } from "./signing.ts";
import { ALICE as ALICE_CID, BOB as BOB_CID, kit, PSEUDONYM_SECRET, TENANT, TEST_SECRET } from "./testkit.test-util.ts";
import { createPlatform, MemoryCredentials, MemoryTenancy } from "./index.ts";

const T = "t1";
const ALICE: ActionPrincipal = { tenant_id: T, subject_id: "sub_alice", agent: "agent:copilot" };
const BOB: ActionPrincipal = { tenant_id: T, subject_id: "sub_bob" };
const MALLORY: ActionPrincipal = { tenant_id: "t_other", subject_id: "sub_alice", roles: ["tenant_admin", "auditor", "pii_reader"] };

function clock(): () => Date {
  let t = Date.parse("2026-12-20T12:00:00Z");
  return () => new Date((t += 1000));
}

function obj(o: Partial<OntologyObject> & Pick<OntologyObject, "type" | "id">): OntologyObject {
  return { tenant_id: T, readers: [], owner: null, classification: "internal", properties: {}, source_events: [], updated_at: "2026-12-20T11:00:00Z", ...o };
}

function setup(persist?: { audit?: ActionAuditStore; snapshots?: OntologySnapshotStore }) {
  const schema = defaultRegistry({ clock: () => new Date("2026-12-20T09:00:00Z") });
  // A PII column, so masking on the read surface is exercised against the governed schema.
  const dev = schema.objectType("Device")!;
  schema.registerObjectType({ name: dev.name, description: dev.description, primary_key: dev.primary_key, tags: dev.tags, properties: [...dev.properties, { name: "serial", kind: "string", nullable: true, pii: true }] });
  const ont = new Ontology({ registry: schema });
  ont.upsert(obj({ type: "Account", id: "sub_alice", owner: "sub_alice" }));
  ont.upsert(obj({ type: "File", id: "f1", owner: "sub_alice", properties: { size_bytes: 2048, media_type: "image/png", version: 1, folder_id: "root" } }));
  ont.upsert(obj({ type: "File", id: "f2", owner: "sub_alice", properties: { size_bytes: 1024, media_type: "text/plain", version: 1, folder_id: "root" } }));
  ont.upsert(obj({ type: "File", id: "fb", owner: "sub_bob", properties: { size_bytes: 9, media_type: "image/png", version: 1, folder_id: null } }));
  ont.upsert(obj({ type: "Device", id: "d1", owner: "sub_alice", properties: { platform: "ios", serial: "SN-123" } }));
  ont.upsert(obj({ type: "Workflow", id: "w1", owner: "sub_alice", properties: { status: "failed" } }));
  ont.link({ type: "owns", from: "Account:sub_alice", to: "File:f1", tenant_id: T } as never);
  ont.link({ type: "owns", from: "Account:sub_alice", to: "File:f2", tenant_id: T } as never);
  ont.link({ type: "owns", from: "Account:sub_alice", to: "Device:d1", tenant_id: T } as never);
  ont.drainChanges();
  const metrics = defaultMetrics(schema);
  const lineage = defaultLineage({ catalog: defaultCatalog(), schema, metrics });
  const actions = new ActionService({ actions: defaultActions(schema, { clock: clock() }), ontology: ont, clock: clock() });
  const api = new OntologyApi({ ontology: ont, schema, metrics, lineage, actions, ...(persist ? { persist } : {}) });
  return { schema, ont, api };
}

const call = (api: OntologyApi, p: ActionPrincipal, method: string, path: string, body?: unknown, query = "") =>
  api.handle(p, method, path, new URLSearchParams(query), body) as Promise<ApiResponse>;
const B = (r: ApiResponse) => r.body as Record<string, any>;

test("ontology api: tool descriptors cover the read surface and every live action, with strict JSON Schemas", () => {
  const { api } = setup();
  const tools = api.tools();
  const names = tools.map((t) => t.name);
  for (const n of ["ontology.describe", "ontology.find", "ontology.neighbours", "ontology.traverse", "ontology.paths", "ontology.metric", "ontology.lineage_impact", "ontology_action.file.share", "ontology_action.revenue.adjust"]) {
    assert.ok(names.includes(n), n);
  }
  for (const t of tools) {
    assert.equal(t.inputSchema.type, "object", t.name);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
  }
  // Descriptors are copies: a caller mutating them cannot change the next listing.
  (tools[0]!.inputSchema as Record<string, unknown>).additionalProperties = true;
  assert.equal(api.tools()[0]!.inputSchema.additionalProperties, false);
});

test("ontology api: search, neighbours, traversal and paths are permission-aware and mask PII", async () => {
  const { api } = setup();
  const found = await call(api, ALICE, "POST", "/v1/ontology/query", { type: "File", where: [{ property: "media_type", op: "eq", value: "image/png" }], order_by: "-size_bytes" });
  assert.equal(found.status, 200);
  assert.deepEqual(B(found).objects.map((o: OntologyObject) => o.id), ["f1"]);
  assert.equal(B(await call(api, BOB, "POST", "/v1/ontology/query", { type: "File", where: [{ property: "media_type", op: "eq", value: "image/png" }] })).objects[0].id, "fb");
  // Tenant isolation: the same subject id in another tenant sees nothing.
  assert.equal(B(await call(api, MALLORY, "POST", "/v1/ontology/query", {})).total, 0);

  const dev = B(await call(api, ALICE, "POST", "/v1/ontology/query", { type: "Device" })).objects[0];
  assert.equal(dev.properties.serial, "[masked]");
  assert.equal(dev.properties.platform, "ios");
  const devPii = B(await call(api, { ...ALICE, roles: ["pii_reader"] }, "POST", "/v1/ontology/query", { type: "Device" })).objects[0];
  assert.equal(devPii.properties.serial, "SN-123");

  const nb = await call(api, ALICE, "GET", "/v1/ontology/neighbours", undefined, "ref=Account:sub_alice&direction=out&link_type=owns");
  assert.equal(nb.status, 200);
  assert.deepEqual(B(nb).neighbours.map((n: { object: OntologyObject }) => n.object.id).sort(), ["d1", "f1", "f2"]);
  assert.equal(B(nb).neighbours.find((n: { object: OntologyObject }) => n.object.id === "d1").object.properties.serial, "[masked]");
  assert.deepEqual(B(await call(api, BOB, "GET", "/v1/ontology/neighbours", undefined, "ref=Account:sub_alice")).neighbours, []);

  const tr = await call(api, ALICE, "POST", "/v1/ontology/traverse", { ref: "File:f1", depth: 2 });
  assert.deepEqual(B(tr).hits.map((h: { object: OntologyObject; depth: number }) => `${h.object.id}@${h.depth}`).sort(), ["d1@2", "f2@2", "sub_alice@1"]);
  const paths = await call(api, ALICE, "POST", "/v1/ontology/paths", { from: "File:f1", to: "File:f2", max_depth: 3 });
  assert.equal(B(paths).paths.length, 1);
  assert.equal(B(paths).paths[0].steps.length, 2);

  // Depth limits and strict inputs.
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/traverse", { ref: "File:f1", depth: 7 })).status, 400);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/query", { type: "File", sneaky: true })).status, 400);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/query", { where: [{ property: "x", op: "regex", value: ".*" }] })).status, 400);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/query", { type: "Spaceship" })).status, 400);
  assert.equal((await call(api, ALICE, "GET", "/v1/ontology/neighbours", undefined, "ref=nope")).status, 400);
  assert.equal((await call(api, ALICE, "GET", "/v1/ontology/neighbours", undefined, "ref=File:f1&tenant_id=t_other")).status, 400);
  assert.equal((await call(api, ALICE, "GET", "/v1/ontology/query")).status, 405);
  assert.equal((await call(api, ALICE, "GET", "/v1/ontology/nope")).status, 404);
  assert.equal(await api.handle(ALICE, "GET", "/v1/objects/File/f1", new URLSearchParams(), undefined), null);
});

test("ontology api: governed metrics compute by their canonical definition; lineage impact reaches metrics", async () => {
  const { api } = setup();
  const defs = B(await call(api, ALICE, "GET", "/v1/ontology/metrics")).metrics.map((m: { name: string }) => m.name);
  assert.ok(defs.includes("storage_bytes") && defs.includes("workflow_failure_rate"));
  const m = await call(api, ALICE, "POST", "/v1/ontology/metrics/storage_bytes", { group_by: ["media_type"] });
  assert.equal(m.status, 200);
  const rows = Object.fromEntries(B(m).rows.map((r: { group: { media_type: string }; value: number }) => [r.group.media_type, r.value]));
  assert.deepEqual(rows, { "image/png": 2048, "text/plain": 1024 });
  const narrowed = await call(api, ALICE, "POST", "/v1/ontology/metrics/file_count", { where: [{ property: "size_bytes", op: "gt", value: 1500 }] });
  assert.equal(B(narrowed).rows[0].value, 1);
  // Bob's view of the same metric counts only what Bob may read.
  assert.equal(B(await call(api, BOB, "POST", "/v1/ontology/metrics/file_count", {})).rows[0].value, 1);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/metrics/nope", {})).status, 404);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/metrics/storage_bytes", { group_by: ["no_such_prop"] })).status, 422);

  const imp = await call(api, ALICE, "GET", "/v1/ontology/lineage/impact", undefined, "node=column:normalized.events.p_size_bytes&direction=downstream");
  assert.equal(imp.status, 200);
  const ids = B(imp).entries.map((e: { node: { id: string } }) => e.node.id);
  assert.ok(ids.includes("property:File.size_bytes"));
  assert.ok(ids.includes("metric:storage_bytes"));
  assert.ok(ids.includes("metric:avg_file_size_bytes"));
  assert.equal((await call(api, ALICE, "GET", "/v1/ontology/lineage/impact", undefined, "node=column:nope")).status, 404);
  assert.equal((await call(api, ALICE, "GET", "/v1/ontology/lineage/impact", undefined, "node=dataset:raw.events&direction=sideways")).status, 400);
});

test("ontology api: actions dry-run, apply, deny and version-check through REST and tools/call; audit is role-gated", async () => {
  const { api, ont } = setup();
  const list = B(await call(api, ALICE, "GET", "/v1/ontology/actions", undefined, "object_type=File")).actions.map((a: { name: string }) => a.name);
  assert.deepEqual(list.sort(), ["file.delete", "file.move", "file.share", "file.unshare"]);

  // tools/call defaults to a dry-run: the planned change is returned, nothing is committed.
  const dry = await call(api, ALICE, "POST", "/v1/ontology/tools/call", { name: "ontology_action.file.move", arguments: { target: "f1", folder_id: "photos" } });
  assert.equal(dry.status, 200);
  assert.equal(B(dry).isError, false);
  assert.equal(B(dry).structuredContent.committed, false);
  assert.deepEqual(B(dry).structuredContent.changes, [{ kind: "set_property", property: "folder_id", before: "root", after: "photos" }]);
  assert.equal(JSON.parse(B(dry).content[0].text).audit.outcome, "dry_run");
  assert.equal(ont.raw("File", "f1", T)!.properties.folder_id, "root");

  // A real commit over REST, with the current action version.
  const version = B(await call(api, ALICE, "GET", "/v1/ontology/actions", undefined, "object_type=File")).actions.find((a: { name: string }) => a.name === "file.move").version;
  const stale = await call(api, ALICE, "POST", "/v1/ontology/actions/file.move/apply", { target: "f1", params: { folder_id: "photos" }, expected_version: version + 1 });
  assert.equal(stale.status, 409);
  const applied = await call(api, ALICE, "POST", "/v1/ontology/actions/file.move/apply", { target: "f1", params: { folder_id: "photos" }, expected_version: version });
  assert.equal(applied.status, 200);
  assert.equal(B(applied).committed, true);
  assert.equal(ont.raw("File", "f1", T)!.properties.folder_id, "photos");
  assert.equal(B(applied).audit.agent, "agent:copilot");

  // Row-level: Bob cannot see Alice's file, so the target does not exist for him.
  assert.equal((await call(api, BOB, "POST", "/v1/ontology/actions/file.move/apply", { target: "f1", params: { folder_id: "x" } })).status, 404);
  // RBAC: retry needs operator or tenant_admin.
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/actions/workflow.retry/apply", { target: "w1" })).status, 403);
  const retried = await call(api, { ...ALICE, roles: ["operator"] }, "POST", "/v1/ontology/tools/call", { name: "ontology_action.workflow.retry", arguments: { target: "w1", dry_run: false } });
  assert.equal(retried.status, 200);
  assert.equal(ont.raw("Workflow", "w1", T)!.properties.status, "pending");
  // Pre-condition: the workflow is no longer failed.
  assert.equal((await call(api, { ...ALICE, roles: ["operator"] }, "POST", "/v1/ontology/actions/workflow.retry/dry-run", { target: "w1" })).status, 409);
  // Typed params.
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/actions/file.move/dry-run", { target: "f1", params: { folder_id: 42 } })).status, 422);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/actions/file.move/dry-run", { target: "f1", params: [] })).status, 400);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/actions/file.move/dry-run", { target: "f1", tenant_id: "t_other" })).status, 400);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/tools/call", { name: "ontology_action.nope", arguments: { target: "f1" } })).status, 404);
  assert.equal((await call(api, ALICE, "POST", "/v1/ontology/tools/call", { name: "ontology.metric", arguments: { name: "file_count" } })).status, 200);

  // Audit: role-gated, tenant-scoped, and the chain verifies.
  assert.equal((await call(api, ALICE, "GET", "/v1/ontology/audit")).status, 403);
  const audit = await call(api, { ...BOB, roles: ["auditor"] }, "GET", "/v1/ontology/audit");
  assert.equal(audit.status, 200);
  assert.deepEqual(B(audit).chain, { ok: true });
  const outcomes = B(audit).entries.map((e: { outcome: string }) => e.outcome);
  assert.ok(outcomes.includes("dry_run") && outcomes.includes("applied") && outcomes.includes("denied") && outcomes.includes("rejected"));
  assert.equal(B(await call(api, MALLORY, "GET", "/v1/ontology/audit")).entries.length, 0);
  assert.equal(B(await call(api, { ...BOB, roles: ["auditor"] }, "GET", "/v1/ontology/audit", undefined, "target=Workflow:w1")).entries.every((e: { target: string }) => e.target === "Workflow:w1"), true);
});

test("ontology api: committed actions and the audit chain persist and round-trip through the object store", async () => {
  const store = new MemoryObjectStore();
  const audit = new ActionAuditStore(store);
  const snapshots = new OntologySnapshotStore(store, "ontology/snapshot.json", clock());
  const { api, schema } = setup({ audit, snapshots });
  // Concurrent calls: saves are serialized, so compare-and-swap never trips on our own writes.
  const rs = await Promise.all([
    call(api, ALICE, "POST", "/v1/ontology/actions/file.move/apply", { target: "f2", params: { folder_id: "docs" } }),
    call(api, ALICE, "POST", "/v1/ontology/actions/file.share/dry-run", { target: "f2", params: { subject_id: "sub_bob" } }),
    call(api, ALICE, "POST", "/v1/ontology/actions/file.share/apply", { target: "f2", params: { subject_id: "sub_bob" } }),
  ]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
  const log = await audit.load();
  assert.equal(log.length, 3);
  assert.equal(log.head(), api.actions.audit.head());
  assert.deepEqual(log.verify(), { ok: true });
  const restored = await snapshots.load({ registry: schema });
  assert.equal(restored.raw("File", "f2", T)!.properties.folder_id, "docs");
  assert.deepEqual(restored.raw("File", "f2", T)!.readers, ["sub_bob"]);
  // The persisted log continues the same chain in a fresh API.
  const api2 = createOntologyApi({ ontology: restored, catalog: defaultCatalog() }, { audit: log, persist: { audit } });
  assert.equal((await call(api2, ALICE, "POST", "/v1/ontology/actions/file.move/dry-run", { target: "f2", params: { folder_id: "root" } })).status, 200);
  assert.equal((await audit.load()).length, 4);
  // A different, forked log can never overwrite the stored history.
  const forked = createOntologyApi({ ontology: restored, catalog: defaultCatalog() }, { audit: new ActionAuditLog(), persist: { audit } });
  await assert.rejects(call(forked, ALICE, "POST", "/v1/ontology/actions/file.move/dry-run", { target: "f2", params: { folder_id: "root" } }), /refusing to rewrite history/);
});

test("HTTP: /v1/ontology routes serve agents over the wire with session-derived principals", async () => {
  const k = kit();
  const p = k.platform;
  const sessions: Record<string, string> = { "sess-alice": ALICE_CID, "sess-bob": BOB_CID, "sess-bad": ALICE_CID };
  const subject = (cid: string) => p.pseudonymizer.subject(TENANT, cid);
  const server = createHttpServer(p, {
    resolveViewer: async (req) => {
      const cid = sessions[String(req.headers.authorization ?? "").replace(/^Bearer /, "")];
      return cid ? { tenant_id: TENANT, subject_id: subject(cid) } : null;
    },
    // Roles come from an authoritative directory; a resolver that tries to swap identity is refused.
    resolvePrincipal: async (req, v) =>
      String(req.headers.authorization) === "Bearer sess-bad" ? { ...v, subject_id: subject(BOB_CID) } : { ...v, roles: v.subject_id === subject(BOB_CID) ? ["auditor"] : [], agent: "agent:test" },
    ontologyApi: createOntologyApi(p),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = (s: string) => ({ authorization: `Bearer ${s}`, "content-type": "application/json" });
  try {
    const body = JSON.stringify({
      events: [
        { event_id: "e1", schema_version: "1.0", product: "cumulus-cloud", event_type: "file.uploaded", occurred_at: "2026-11-12T10:00:00Z", tenant_id: TENANT, subject_cid: ALICE_CID, object_id: "file_h", purpose: "service_operation", payload: { size_bytes: 9, media_type: "image/png" } },
      ],
    });
    assert.equal((await fetch(`${base}/v1/events`, { method: "POST", headers: signedHeaders("key_cloud", TEST_SECRET, body), body })).status, 200);

    assert.equal((await fetch(`${base}/v1/ontology/schema`)).status, 401);
    const schema = (await (await fetch(`${base}/v1/ontology/schema`, { headers: auth("sess-alice") })).json()) as { object_types: { name: string }[] };
    assert.ok(schema.object_types.some((t) => t.name === "File"));

    const q = await fetch(`${base}/v1/ontology/query`, { method: "POST", headers: auth("sess-alice"), body: JSON.stringify({ type: "File" }) });
    assert.equal(q.status, 200);
    assert.deepEqual(((await q.json()) as { objects: { id: string }[] }).objects.map((o) => o.id), ["file_h"]);
    const qb = await fetch(`${base}/v1/ontology/query`, { method: "POST", headers: auth("sess-bob"), body: JSON.stringify({ type: "File" }) });
    assert.equal(((await qb.json()) as { total: number }).total, 0);

    assert.equal((await fetch(`${base}/v1/ontology/query`, { method: "POST", headers: { authorization: "Bearer sess-alice", "content-type": "text/plain" }, body: "{}" })).status, 415);
    assert.equal((await fetch(`${base}/v1/ontology/query`, { method: "POST", headers: auth("sess-alice"), body: "{not json" })).status, 400);
    assert.equal((await fetch(`${base}/v1/ontology/query`, { method: "DELETE", headers: auth("sess-alice") })).status, 405);
    assert.equal((await fetch(`${base}/v1/ontology/schema`, { headers: auth("sess-bad") })).status, 403);

    const tools = (await (await fetch(`${base}/v1/ontology/tools`, { headers: auth("sess-alice") })).json()) as { tools: { name: string }[] };
    assert.ok(tools.tools.some((t) => t.name === "ontology_action.file.move"));
    const dry = await fetch(`${base}/v1/ontology/tools/call`, { method: "POST", headers: auth("sess-alice"), body: JSON.stringify({ name: "ontology_action.file.move", arguments: { target: "file_h", folder_id: "inbox" } }) });
    assert.equal(dry.status, 200);
    assert.equal(((await dry.json()) as { structuredContent: { committed: boolean } }).structuredContent.committed, false);
    const apply = await fetch(`${base}/v1/ontology/actions/file.move/apply`, { method: "POST", headers: auth("sess-alice"), body: JSON.stringify({ target: "file_h", params: { folder_id: "inbox" } }) });
    assert.equal(apply.status, 200);
    assert.equal(p.ontology.raw("File", "file_h", TENANT)!.properties.folder_id, "inbox");
    assert.equal((await fetch(`${base}/v1/ontology/actions/file.move/apply`, { method: "POST", headers: auth("sess-bob"), body: JSON.stringify({ target: "file_h", params: { folder_id: "x" } }) })).status, 404);

    const audit = await fetch(`${base}/v1/ontology/audit`, { headers: auth("sess-bob") });
    assert.equal(audit.status, 200);
    const entries = ((await audit.json()) as { entries: { outcome: string; agent: string }[] }).entries;
    assert.deepEqual(entries.map((e) => e.outcome), ["dry_run", "applied", "rejected"]);
    assert.equal(entries[0]!.agent, "agent:test");
    assert.equal((await fetch(`${base}/v1/ontology/audit`, { headers: auth("sess-alice") })).status, 403);

    // The existing routes are unchanged.
    assert.equal((await fetch(`${base}/v1/objects/File/file_h`, { headers: auth("sess-alice") })).status, 200);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("createPlatform builds the ontology API only when asked, over the live platform", async () => {
  const store = new MemoryObjectStore();
  const tenancy = new MemoryTenancy().add("org_api", "cid_api");
  const credentials = new MemoryCredentials();
  const base = { store, tenancy, credentials, pseudonymSecret: PSEUDONYM_SECRET };
  assert.equal(createPlatform(base).ontologyApi, undefined);

  const platform = createPlatform({ ...base, ontologyApi: true });
  const api = platform.ontologyApi!;
  assert.ok(api);
  const p: ActionPrincipal = { tenant_id: "org_api", subject_id: "sub_a", agent: "agent:test" };
  const schema = await api.handle(p, "GET", "/v1/ontology/schema", new URLSearchParams(), undefined);
  assert.equal(schema?.status, 200);
  assert.ok((schema?.body as { object_types: unknown[] }).object_types.length > 0);

  // The API reads the same live ontology the pipeline writes to.
  platform.ontology.upsert({ type: "File", id: "f_live", tenant_id: "org_api", readers: [], owner: "sub_a", classification: "internal", properties: { size_bytes: 4096, media_type: "text/plain" }, source_events: [], updated_at: "2026-12-21T00:00:00Z" });
  const metric = await api.handle(p, "POST", "/v1/ontology/metrics/storage_bytes", new URLSearchParams(), {});
  assert.equal(metric?.status, 200);
  assert.equal((metric?.body as { rows: { value: number }[] }).rows[0]!.value, 4096);
});

test("HTTP: without an ontologyApi the /v1/ontology routes do not exist", async () => {
  const server = createHttpServer(kit().platform, { resolveViewer: async () => ({ tenant_id: TENANT, subject_id: "s" }) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/v1/ontology/schema`)).status, 404);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
