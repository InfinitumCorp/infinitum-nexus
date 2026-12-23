// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ontology, type OntologyObject } from "./ontology.ts";
import { defaultRegistry } from "./ontology-registry.ts";
import { FileObjectStore, MemoryObjectStore, PreconditionFailed } from "./storage.ts";
import {
  ActionAuditLog,
  ActionAuditStore,
  ActionError,
  ActionRegistry,
  ActionService,
  GENESIS_HASH,
  defaultActions,
  httpStatusOf,
  type ActionPrincipal,
} from "./ontology-actions.ts";

const T = "t1";
const ALICE: ActionPrincipal = { tenant_id: T, subject_id: "sub_alice" };
const BOB: ActionPrincipal = { tenant_id: T, subject_id: "sub_bob" };

function clock(): () => Date {
  let t = Date.parse("2026-12-20T12:00:00Z");
  return () => new Date((t += 1000));
}

function obj(o: Partial<OntologyObject> & Pick<OntologyObject, "type" | "id">): OntologyObject {
  return { tenant_id: T, readers: [], owner: null, classification: "internal", properties: {}, source_events: [], updated_at: "2026-12-20T11:00:00Z", ...o };
}

function setup() {
  const schema = defaultRegistry({ clock: () => new Date("2026-12-20T09:00:00Z") });
  const ont = new Ontology({ registry: schema });
  ont.upsert(obj({ type: "File", id: "f1", owner: ALICE.subject_id, properties: { size_bytes: 10, media_type: "image/png", version: 1, folder_id: "root" } }));
  ont.upsert(obj({ type: "File", id: "secret", owner: ALICE.subject_id, classification: "restricted", properties: { size_bytes: 1, media_type: null, version: 1, folder_id: null } }));
  ont.upsert(obj({ type: "Dataset", id: "d1", properties: { zone: "curated", row_count: 5 } }));
  ont.upsert(obj({ type: "Dataset", id: "d_raw", properties: { zone: "raw", row_count: 1 } }));
  ont.upsert(obj({ type: "License", id: "lic1", properties: { terms: "first_party" } }));
  ont.upsert(obj({ type: "License", id: "lic2", properties: { terms: "licensed" } }));
  ont.upsert(obj({ type: "Workflow", id: "w1", properties: { status: "failed" } }));
  ont.upsert(obj({ type: "RevenueAllocation", id: "r1", properties: { amount_minor: 100, currency: "EUR" } }));
  ont.drainChanges();
  const svc = new ActionService({ actions: defaultActions(schema, { clock: clock() }), ontology: ont, clock: clock() });
  return { schema, ont, svc };
}

test("action registry: specs are validated against the governed schema; versions bump only on change", () => {
  const { schema } = setup();
  const r = new ActionRegistry(schema, { clock: clock() });
  const ok = { name: "file.rename_folder", description: "x", object_type: "File" as const, params: [{ name: "folder_id", kind: "string" as const }], effects: [{ kind: "set_property" as const, property: "folder_id", from: { param: "folder_id" } }] };
  assert.equal(r.register(ok).version, 1);
  assert.equal(r.register(ok).version, 1);
  assert.equal(r.register({ ...ok, description: "y" }).version, 2);
  const bad = (spec: object, re: RegExp) => assert.throws(() => r.register({ ...ok, ...spec } as never), (e: unknown) => e instanceof ActionError && re.test(e.message));
  bad({ name: "Bad Name" }, /invalid action name/);
  bad({ object_type: "Nope" }, /not registered/);
  bad({ effects: [] }, /at least one effect/);
  bad({ effects: [{ kind: "set_property", property: "owner", from: { value: "x" } }] }, /reserved/);
  bad({ effects: [{ kind: "set_property", property: "folder_id", from: { param: "missing" } }] }, /unknown parameter missing/);
  bad({ params: [{ name: "folder_id", kind: "integer" }] }, /integer but folder_id is string/);
  bad({ effects: [{ kind: "add_link", link_type: "licensed_by", other: { value: "License:x" }, direction: "in" }] }, /cannot be the target of licensed_by/);
  bad({ effects: [{ kind: "delete_object" }, { kind: "set_property", property: "folder_id", from: { value: "a" } }] }, /only effect/);
  bad({ policy: { max_classification: "secret" } }, /unknown classification/);
  // Round trip.
  const again = ActionRegistry.fromJSON(JSON.parse(JSON.stringify(r.toJSON())), schema);
  assert.deepEqual(again.toJSON(), r.toJSON());
  // Deprecated actions disappear from the agent tools and refuse to run.
  r.deprecate("file.rename_folder", "use file.move");
  assert.ok(!r.toolDescriptors().some((t) => t.name === "ontology_action.file.rename_folder"));
});

test("dry run returns the exact planned change and commits nothing", () => {
  const { ont, svc } = setup();
  const before = structuredClone(ont.raw("File", "f1", T));
  const r = svc.dryRun(ALICE, "file.move", "f1", { folder_id: "photos" });
  assert.equal(r.status, "ok");
  assert.equal(r.committed, false);
  assert.deepEqual(r.changes, [{ kind: "set_property", property: "folder_id", before: "root", after: "photos" }]);
  assert.equal(r.after?.properties.folder_id, "photos");
  assert.deepEqual(ont.raw("File", "f1", T), before);
  assert.deepEqual(ont.drainChanges(), []);
  assert.equal(r.audit.outcome, "dry_run");
  assert.equal(httpStatusOf(r.status), 200);
});

test("apply commits property, reader and link changes, validated by the schema", () => {
  const { ont, svc } = setup();
  const moved = svc.apply(ALICE, "file.move", "f1", { folder_id: "photos" });
  assert.equal(moved.committed, true);
  assert.equal(ont.raw("File", "f1", T)?.properties.folder_id, "photos");
  // Sharing makes the file readable by Bob.
  assert.equal(ont.get(BOB, "File", "f1"), undefined);
  assert.equal(svc.apply(ALICE, "file.share", "f1", { subject_id: BOB.subject_id }).committed, true);
  assert.ok(ont.get(BOB, "File", "f1"));
  // Repeating is a no-op plan.
  assert.deepEqual(svc.dryRun(ALICE, "file.share", "f1", { subject_id: BOB.subject_id }).changes, []);
  svc.apply(ALICE, "file.unshare", "f1", { subject_id: BOB.subject_id });
  assert.equal(ont.get(BOB, "File", "f1"), undefined);
  // Links: the licensed_by link is many_to_one, so a second licence is refused by cardinality.
  const steward: ActionPrincipal = { ...BOB, roles: ["data_steward"] };
  assert.equal(svc.apply(steward, "dataset.license", "d1", { license: "License:lic1" }).committed, true);
  assert.deepEqual(ont.allLinks(T), [{ type: "licensed_by", from: "Dataset:d1", to: "License:lic1", tenant_id: T }]);
  const second = svc.apply(steward, "dataset.license", "d1", { license: "License:lic2" });
  assert.equal(second.status, "invalid");
  assert.match(second.reasons.join(), /already has a licensed_by link/);
  assert.equal(ont.allLinks(T).length, 1);
  // Deletion goes through the ontology, which removes links and index entries.
  assert.equal(svc.apply(ALICE, "file.delete", "f1").committed, true);
  assert.equal(ont.raw("File", "f1", T), undefined);
});

test("typed parameter validation", () => {
  const { svc } = setup();
  const fin: ActionPrincipal = { ...BOB, roles: ["finance"], attributes: { mfa: true } };
  const bad = (params: Record<string, unknown>, re: RegExp) => {
    const r = svc.dryRun(fin, "revenue.adjust", "r1", params);
    assert.equal(r.status, "invalid");
    assert.equal(httpStatusOf(r.status), 422);
    assert.match(r.reasons.join("; "), re);
  };
  bad({}, /amount_minor is required/);
  bad({ amount_minor: "100" }, /finite number/);
  bad({ amount_minor: 1.5 }, /integer/);
  bad({ amount_minor: -1 }, />= 0/);
  bad({ amount_minor: 1, extra: true }, /unknown parameter extra/);
  const steward: ActionPrincipal = { ...BOB, roles: ["data_steward"] };
  assert.match(svc.dryRun(steward, "dataset.license", "d1", { license: "Dataset:d1" }).reasons.join(), /must reference License/);
  assert.match(svc.dryRun(steward, "dataset.license", "d1", { license: "garbage" }).reasons.join(), /Type:id/);
  assert.equal(svc.apply(fin, "revenue.adjust", "r1", { amount_minor: 250 }).committed, true);
});

test("policy denial: RBAC, ABAC attributes, row-level ownership, classification ceiling and column roles", () => {
  const { ont, svc } = setup();
  // RBAC.
  const noRole = svc.apply(BOB, "workflow.retry", "w1");
  assert.equal(noRole.status, "forbidden");
  assert.equal(noRole.audit.outcome, "denied");
  assert.equal(noRole.before, undefined, "a caller without the role learns nothing about the target");
  // ABAC: finance without MFA.
  assert.match(svc.apply({ ...BOB, roles: ["finance"], attributes: { mfa: false } }, "revenue.adjust", "r1", { amount_minor: 1 }).reasons.join(), /attribute mfa/);
  // Row-level: Bob cannot read Alice's private file, so it does not exist for him (404, not 403).
  const hidden = svc.apply(BOB, "file.move", "f1", { folder_id: "x" });
  assert.equal(hidden.status, "not_found");
  // Bob can read it once shared, but still is not the owner.
  svc.apply(ALICE, "file.share", "f1", { subject_id: BOB.subject_id });
  assert.equal(svc.apply(BOB, "file.move", "f1", { folder_id: "x" }).status, "forbidden");
  // An admin may delete what they do not own.
  assert.equal(svc.dryRun({ ...BOB, roles: ["tenant_admin"] }, "file.delete", "f1").status, "ok");
  // Classification ceiling.
  assert.match(svc.dryRun(ALICE, "file.share", "secret", { subject_id: "sub_x" }).reasons.join(), /restricted/);
  // Column-level: a custom action that writes a column guarded by a role.
  svc.actions.register({
    name: "dataset.set_zone",
    description: "Set a dataset zone.",
    object_type: "Dataset",
    params: [{ name: "zone", kind: "enum", values: ["raw", "curated", "serving"], required: true }],
    policy: { column_roles: { zone: ["data_steward"] } },
    effects: [{ kind: "set_property", property: "zone", from: { param: "zone" } }],
  });
  const col = svc.apply(BOB, "dataset.set_zone", "d1", { zone: "raw" });
  assert.equal(col.status, "forbidden");
  assert.match(col.reasons.join(), /writing zone requires/);
  assert.equal(ont.raw("Dataset", "d1", T)?.properties.zone, "curated");
});

test("pre-conditions and expected action version", () => {
  const { ont, svc } = setup();
  const steward: ActionPrincipal = { ...BOB, roles: ["data_steward"] };
  const raw = svc.apply(steward, "dataset.promote", "d_raw");
  assert.equal(raw.status, "precondition_failed");
  assert.equal(httpStatusOf(raw.status), 409);
  assert.equal(ont.raw("Dataset", "d_raw", T)?.properties.zone, "raw");
  assert.equal(svc.apply(steward, "dataset.promote", "d1", {}, { expectedVersion: 2 }).status, "precondition_failed");
  assert.equal(svc.apply(steward, "dataset.promote", "d1", {}, { expectedVersion: 1 }).committed, true);
  assert.equal(ont.raw("Dataset", "d1", T)?.properties.zone, "serving");
  // Now it is serving, the precondition fails on a second run.
  assert.equal(svc.dryRun(steward, "dataset.promote", "d1").status, "precondition_failed");
  const op: ActionPrincipal = { ...BOB, roles: ["operator"] };
  assert.equal(svc.apply(op, "workflow.retry", "w1").committed, true);
  assert.equal(svc.apply(op, "workflow.retry", "w1").status, "precondition_failed");
});

test("audit log: hash-chained, frozen, PII redacted, tamper-evident", () => {
  const { svc } = setup();
  svc.dryRun(ALICE, "file.move", "f1", { folder_id: "a" });
  svc.apply(ALICE, "file.share", "f1", { subject_id: BOB.subject_id });
  svc.apply(BOB, "workflow.retry", "w1");
  const log = svc.audit;
  assert.equal(log.length, 3);
  assert.deepEqual(log.verify(), { ok: true });
  const [a, b, c] = log.list();
  assert.equal(a!.prev_hash, GENESIS_HASH);
  assert.equal(b!.prev_hash, a!.hash);
  assert.equal(c!.prev_hash, b!.hash);
  assert.deepEqual(log.list().map((e) => e.outcome), ["dry_run", "applied", "denied"]);
  // PII: the pseudonym Bob was shared with is not stored in clear.
  assert.ok(!JSON.stringify(b).includes(BOB.subject_id));
  assert.match(String(b!.params.subject_id), /^sha256:[0-9a-f]{64}$/);
  // Entries are immutable.
  assert.throws(() => {
    (a as { outcome: string }).outcome = "applied";
  }, TypeError);
  assert.throws(() => {
    (b!.changes as unknown[]).push({});
  }, TypeError);
  log.list().pop();
  assert.equal(log.length, 3);
  // Any edit to a stored copy is detected on load.
  const snap = log.toJSON();
  assert.ok(ActionAuditLog.fromJSON(structuredClone(snap)));
  const edited = structuredClone(snap);
  edited.entries[1]!.outcome = "dry_run";
  assert.throws(() => ActionAuditLog.fromJSON(edited), /hash mismatch/);
  const dropped = structuredClone(snap);
  dropped.entries.splice(1, 1);
  assert.throws(() => ActionAuditLog.fromJSON(dropped), /sequence gap|broken chain/);
  const truncated = structuredClone(snap);
  truncated.entries.pop();
  assert.throws(() => ActionAuditLog.fromJSON(truncated), /head does not match/);
});

test("audit store: persistence round trip and append-only saves", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ontology-audit-"));
  try {
    const { svc } = setup();
    const store = new ActionAuditStore(new FileObjectStore(dir));
    svc.apply(ALICE, "file.move", "f1", { folder_id: "a" });
    await store.save(svc.audit);
    svc.apply(ALICE, "file.move", "f1", { folder_id: "b" });
    await store.save(svc.audit);
    const loaded = await store.load();
    assert.deepEqual(loaded.toJSON(), svc.audit.toJSON());
    // A different history cannot overwrite the stored one.
    const other = setup().svc;
    other.dryRun(BOB, "file.move", "f1", { folder_id: "z" });
    await assert.rejects(store.save(other.audit), PreconditionFailed);
    // Nor can a shorter one.
    const short = ActionAuditLog.fromJSON({ ...svc.audit.toJSON(), entries: svc.audit.toJSON().entries.slice(0, 1), head: svc.audit.list()[0]!.hash });
    await assert.rejects(store.save(short), PreconditionFailed);
    // Memory store works too, and an empty store loads an empty log.
    assert.equal((await new ActionAuditStore(new MemoryObjectStore()).load()).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("agent tool descriptors expose each live action with a JSON Schema input", () => {
  const { svc } = setup();
  const tools = svc.actions.toolDescriptors();
  const names = tools.map((t) => t.name);
  for (const n of ["file.share", "file.move", "dataset.promote", "workflow.retry", "revenue.adjust"]) assert.ok(names.includes(`ontology_action.${n}`));
  const adjust = tools.find((t) => t.name === "ontology_action.revenue.adjust")!;
  assert.deepEqual(adjust.inputSchema.required, ["target", "amount_minor"]);
  assert.deepEqual((adjust.inputSchema.properties as Record<string, unknown>).amount_minor, { type: "integer", minimum: 0 });
  const lic = tools.find((t) => t.name === "ontology_action.dataset.license")!;
  assert.equal(((lic.inputSchema.properties as Record<string, { pattern: string }>).license).pattern, "^(License):.+$");
  // Agents are recorded as such.
  const r = svc.dryRun({ ...ALICE, agent: "nexus-assistant" }, "file.move", "f1", { folder_id: "x" });
  assert.equal(r.audit.agent, "nexus-assistant");
});

test("httpStatusOf maps every plan status to a distinct HTTP code", () => {
  const map = {
    ok: 200,
    not_found: 404,
    forbidden: 403,
    invalid: 422,
    precondition_failed: 409,
  } as const;
  for (const [status, code] of Object.entries(map)) {
    assert.equal(httpStatusOf(status as keyof typeof map), code);
  }
  assert.equal(new Set(Object.values(map)).size, 5);
});

test("audit log: fromJSON rejects malformed snapshots and round-trips an empty log", () => {
  assert.throws(() => ActionAuditLog.fromJSON(null), /not an audit log snapshot/);
  assert.throws(() => ActionAuditLog.fromJSON({ format: "other", entries: [] }), /not an audit log snapshot/);
  assert.throws(() => ActionAuditLog.fromJSON({ format: "infinitum.ontology.audit/v1" }), /not an audit log snapshot/);
  const empty = new ActionAuditLog();
  const back = ActionAuditLog.fromJSON(empty.toJSON());
  assert.equal(back.length, 0);
  assert.deepEqual(back.verify(), { ok: true });
  assert.equal(back.toJSON().head, GENESIS_HASH);
});
