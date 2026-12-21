# Infinitum Ontology

Status: implemented in `packages/data-platform` on branch `oc-cloud/infinitum-nexus-20261213`, with
unit and HTTP integration tests. It is not deployed anywhere.

The Infinitum Ontology is a Databricks Unity Ontology / Palantir-style semantic layer for the
Cumulus data platform. It defines **once** how business data connects (Object Types and Link
Types) and how numbers are calculated (governed metrics and derived attributes), so people,
dashboards and AI agents stop guessing where data lives and how to compute an answer. On top
of that model it adds field-level lineage and impact analysis, governed Action Types with
policy checks and dry-run, a permission-aware query/traversal engine, durable snapshots, and
one read/action surface shared by REST callers and MCP-style agent tools.

Everything lives in TypeScript/Node with no extra dependencies. It extends the existing
`ontology.ts` module and `migrations/0001_ontology_policy.sql`; no export or test was removed.

## Module map

| Module | What it owns |
|---|---|
| `src/ontology.ts` | Base object store: `OBJECT_TYPES`, `LINK_TYPES`, `Ontology` (tenant isolation, row-level `canRead`, `get`/`search`/`linksOf`, change journal, JSON round-trip). |
| `src/ontology-registry.ts` | `OntologyRegistry`: versioned Object Types and Link Types, validation, breaking-change guard, schema history, `defaultRegistry()`. |
| `src/ontology-metrics.ts` | `MetricRegistry`: governed aggregate and ratio metrics, derived attributes, permission-aware group-by computation, `defaultMetrics(schema)`. |
| `src/ontology-query.ts` | Query engine: `findObjects`, `neighbours`, `traverse`, `findPaths`; checksummed `OntologySnapshot` and `OntologySnapshotStore`. |
| `src/ontology-lineage.ts` | `LineageGraph`: container and field lineage, provenance, impact analysis, `defaultLineage()`, `LineageStore`. |
| `src/ontology-actions.ts` | `ActionRegistry`, `ActionService` (plan/dryRun/apply), `ActionAuditLog` (hash-chained, append-only), `ActionAuditStore`, `defaultActions()`. |
| `src/ontology-api.ts` | `OntologyApi`: the REST routes under `/v1/ontology/*` and the MCP-style tool descriptors, plus `createOntologyApi(platform)`. |
| `src/ontology-enhanced.ts` | Earlier prototype kept for compatibility. Its exports and tests still pass; new work uses the registry-backed modules above. |

All modules are re-exported from `src/index.ts`.

## 1. Semantic layer: Object Types and Link Types

`OntologyRegistry` is the governed schema (Unity Catalog style).

### Object Types

An Object Type is one of the existing `OBJECT_TYPES` names (`Account`, `Organization`,
`Product`, `File`, `Dataset`, `Event`, `Workflow`, `Device`, `Source`, `Permission`, `License`,
`RevenueAllocation`) with:

- `primary_key`: `"id"` (the object id) or a property whose value must equal the object id;
- `properties`: each with `name`, `kind` (`string`, `number`, `integer`, `boolean`, `timestamp`,
  `enum`), `required`, `nullable`, `values` (for enums), `description`, `pii`;
- `tags`: free-form metadata (`domain: "cumulus"`, `pii: "pseudonymous"`, …);
- `version`, `registered_at`, `updated_at`, optional `deprecated: { since, reason, replaced_by? }`;
- `strict`: when true, undeclared properties are rejected on write (default false).

### Link Types

A Link Type declares `from` and `to` Object Types, a `cardinality` (`one_to_one`,
`one_to_many`, `many_to_one`, `many_to_many`) and `directed` (default true; undirected links
are matched in both directions for duplicates). The registry validates every link written
through an `Ontology` constructed with `{ registry }`:

- endpoints must be allowed by the Link Type's `from`/`to` lists;
- both objects must exist in the same tenant;
- cardinality is enforced: `many_to_one` and `one_to_one` allow a source at most one outgoing
  link of that type; `one_to_many` and `one_to_one` allow a target at most one incoming link;
  duplicates are refused (undirected links match in both directions).

### Versioning and validation

- Registration is validated on every call. Unknown properties, bad kinds, enum values on a
  non-enum, a missing primary key, unknown link endpoints and similar mistakes throw
  `OntologySchemaError` with a `problems` list.
- A changed definition bumps `version` and appends a `SchemaChange` to `history()`. Identical
  re-registration is a no-op.
- Breaking changes (a property removed, a property's kind changed, an optional property made
  required) are refused unless `{ allowBreaking: true }` is passed; even then they are
  recorded as `breaking: true`.
- `deprecateObjectType(name, reason, replacedBy?)` marks a type deprecated without deleting it.
- `toJSON()` / `OntologyRegistry.fromJSON()` round-trip the schema (`format:
  "infinitum.ontology.registry/v1"`) and re-validate every stored definition on load.

`defaultRegistry()` seeds the schema with the domain the pipeline actually writes (Files with
`size_bytes`, `media_type`, `version`, `folder_id`; Datasets with `zone` and `row_count`;
Workflows with `status`; Events; RevenueAllocations; Accounts, Organizations, Devices,
Sources, Licenses, Products, Permissions) and the six link types (`owns`, `shared_with`,
`member_of`, `derived_from`, `licensed_by`, `produced_by`).

```ts
const schema = defaultRegistry();
const ontology = new Ontology({ registry: schema });   // every upsert/link is now validated
schema.registerObjectType({ ...schema.objectType("Device")!, properties: [...schema.objectType("Device")!.properties, { name: "serial", kind: "string", pii: true }] });
```

## 2. Governed metrics and derived attributes

`MetricRegistry` (built against the schema) gives every KPI exactly one canonical,
declarative computation.

- **Derived attributes**: a named per-object value computed from properties with a small
  arithmetic expression: `{ prop }`, `{ lit }`, `{ op: "add" | "sub" | "mul" | "div", args }`.
  Default example: `File.size_mib = size_bytes / 1048576`.
- **Aggregate metrics**: `count`, `count_distinct`, `sum`, `avg`, `min`, `max` over one Object
  Type, optionally over a property or derived attribute and narrowed by declarative filters
  (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `is_null`, `not_null`).
- **Ratio metrics**: one governed metric divided by another (same group-by).

Definitions are validated against the schema (type exists, property declared, numeric where
the aggregation needs it), bump a version when changed, and are recorded in an append-only
history. `compute(ontology, viewer, name, { group_by, where })` reads only the objects the
viewer may read, so a metric can never leak rows a search would hide. `where` filters can only
narrow a metric's own filters, never widen them. Group-by supports up to four properties.

Default metrics: `file_count`, `storage_bytes`, `avg_file_size_bytes`, `dataset_rows`,
`workflow_runs`, `workflow_failures`, `workflow_failure_rate`, `revenue_allocated_minor`.

## 3. Query engine and persistence

`ontology-query.ts` implements the read engine over the live `Ontology`. Every function takes
a `Viewer` and is permission-aware: an unreadable object is never returned and traversal never
routes through it. All results are tenant-scoped.

- `findObjects(ont, viewer, { type?, where?, orderBy?, limit?, offset? })`: typed property
  filters (`eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `in`, `contains`, `exists`), ordering by a
  property / `id` / `updated_at` (prefix `-` for descending, nulls last), paging. Returns
  `{ objects, total }`. Limits: `MAX_LIMIT = 500`.
- `neighbours(ont, viewer, ref, { direction?, linkTypes? })`: one-link neighbours as
  `{ link, direction, object }`.
- `traverse(ont, viewer, ref, depth, { direction?, linkTypes?, limit? })`: breadth-first
  expansion, depth 1–`MAX_DEPTH` (6), each object once, with the `via` link that first reached it.
- `findPaths(ont, viewer, from, to, maxDepth, { direction?, linkTypes?, maxPaths? })`: simple
  multi-hop paths, shortest first, `MAX_PATHS = 100`.
- `refOf` / `parseRef`: canonical `"Type:id"` references.

### Persistence

- `snapshotOf(ont)` produces a `format: "infinitum.ontology.snapshot/v1"` snapshot with a
  SHA-256 checksum; `restoreSnapshot(snap, { registry? })` validates the shape and checksum
  and re-validates every object and link against the registry on load.
- `OntologySnapshotStore(store, key = "ontology/snapshot.json")` saves to the platform
  `ObjectStore` (`FileObjectStore`, `MemoryObjectStore`, S3, …) and uses compare-and-swap via
  `putIf` when the store supports it, so concurrent writers get `PreconditionFailed` instead of
  overwriting. `load()` returns an empty ontology when nothing is stored yet.

## 4. Lineage and provenance

`LineageGraph` records where data comes from and what depends on it.

**Nodes** are containers — `source`, `dataset`, `transformation`, `object_type`, `metric`,
`consumer`, `agent` — or fields that belong to a container — `column` (of a dataset),
`property` and `derived_attribute` (of an object type). Node ids are stable:
`kind:name` for containers, `kind:<parent>.<name>` for fields (for example
`column:normalized.events.p_size_bytes`). `lineageId(kind, name, parent?)` builds them.

**Edges** say "data flows from A to B", optionally `via` a transformation/job/code version and
`recorded_by` an actor, and carry `first_seen` / `last_seen` timestamps. The graph is kept
acyclic, sources take no inputs, consumers and agents are sinks, and a field cannot link to
its own container. Every node and edge change is appended to an immutable audit log.

**Impact analysis** — `downstream(id)`, `upstream(id)`, `impact(id, { direction, max_depth })`
(max depth 64) — returns the root, the affected entries (each with its path and whether the
dependency is `field`-precise or `object`-level), a `by_kind` grouping and, downstream, the
affected `consumers` and `agents`. A container-level edge means "depends on the whole
container", so a change to any field reaches it; reaching a container reaches all of its
fields at object granularity.

`defaultLineage({ catalog, schema, metrics })` derives the graph from real platform metadata:
gateway → `raw.events` → `normalized.events` columns → `pipeline.apply` → File/Account
properties → `curated.files` columns → derived attributes and governed metrics. `LineageStore`
persists a checksummed snapshot to the `ObjectStore` (`ontology/lineage.json`) with
compare-and-swap and full re-validation on load.

## 5. Governed Action Types

An Action Type is a declarative, versioned change that people and agents may make to objects of
one Object Type. `ActionRegistry` (bound to the schema) validates and versions them.

```ts
{
  name: "file.move",
  description: "Move a file to another folder.",
  object_type: "File",
  params: [{ name: "folder_id", kind: "string", required: true, nullable: true, max_length: 128 }],
  preconditions: [{ property: "version", op: "gte", value: 1 }],
  policy: { require_owner: true, max_classification: "confidential" },
  effects: [{ kind: "set_property", property: "folder_id", from: { param: "folder_id" } }],
}
```

- **Parameters**: `string`, `number`, `integer`, `boolean`, `timestamp`, `enum`, `object_ref`
  (with `ref_types`), plus `required`, `nullable`, `values`, `min`, `max`, `max_length`, `pii`.
- **Effects**: `set_property`, `add_reader`, `remove_reader`, `add_link`, `remove_link`,
  `delete_object`. Values come from a parameter, a literal, or the actor's own subject id.
  Identity, tenancy and governance fields (`id`, `tenant_id`, `owner`, `classification`,
  `readers`, `updated_at`, `source_events`) can never be written directly.
- **Pre-conditions**: `PropertyFilter[]` that must all hold on the target before the action runs.
- **Policy** (`ActionPolicy`):
  - `roles` — RBAC: caller needs at least one;
  - `attributes` — ABAC rules (`eq`, `ne`, `in`) over the caller's attributes (e.g. `mfa`);
  - `require_owner` with `owner_override_roles` — row-level ownership;
  - `max_classification` — ABAC ceiling on the target's classification;
  - `column_roles` — column-level write grants per property (e.g. PII columns need `pii_writer`).

`ActionService.plan()` computes the exact changes and before/after images without touching the
ontology. Checks run in this order: action exists and is not deprecated → RBAC roles → ABAC
attributes → target readable by the caller (an unreadable target is `not_found`, so existence
is not leaked) → ownership → classification ceiling → parameter coercion and unknown-parameter
rejection → pre-conditions → column write roles → link cardinality and schema validation of
the after image.

- `dryRun(principal, name, targetId, params)` returns the plan (`status: "ok" | "not_found" |
  "forbidden" | "invalid" | "precondition_failed"`, `changes`, `before`, `after`, `reasons`)
  with `committed: false`. PII columns in the images are masked unless the caller holds
  `pii_reader`.
- `apply(principal, name, targetId, params, { expectedVersion? })` re-plans, validates the
  after image and every new link, then commits all changes or none (the object is rolled back
  if anything fails). `expectedVersion` guards against acting on a different action version.
- `httpStatusOf`: `ok` 200, `not_found` 404, `forbidden` 403, `invalid` 422,
  `precondition_failed` 409.
- `toolDescriptors()` exposes every live action as an MCP-style tool with a JSON Schema input.

`defaultActions(schema)` ships `file.share`, `file.unshare`, `file.move`, `file.delete`,
`dataset.promote`, `dataset.license`, `workflow.retry` and `revenue.adjust` (finance role plus
`mfa` attribute).

### Audit log

Every outcome — `dry_run`, `applied`, `denied`, `rejected` — is appended to an
`ActionAuditLog`. Entries are deep-frozen and hash-chained: each carries `seq`, timestamps,
tenant, actor, agent id, action and version, target, outcome, params (PII params stored only as
SHA-256 digests), changes (reader subjects pseudonymised as `sha256:…`), reasons, `prev_hash`
(genesis `"0" × 64`) and its own SHA-256 `hash`. `verify()` detects edits, removals and
reordering; `fromJSON()` re-verifies on load. `ActionAuditStore` persists the log to the
`ObjectStore` (`ontology/action-audit.json`) with compare-and-swap and refuses any save that is
not a pure append to what is stored, so history cannot be rewritten.

## 6. API and agent surface

`OntologyApi` is framework-free. `http.ts` mounts it under `/v1/ontology/*` when the
`HttpOptions.ontologyApi` is set; without it those routes return 404 and existing routes are
unchanged. `createHttpServer` also accepts an optional `resolvePrincipal(req, viewer)` that
adds roles, attributes and the agent id from authoritative records (directory, MFA state) —
never from request headers or bodies. The session decides tenant and subject: a resolver that
returns a different tenant or subject gets 403. POST bodies must be `application/json` (415
otherwise) and the usual body limit applies (413).

`createOntologyApi({ ontology, catalog }, { clock?, audit?, persist? })` builds the default
schema, metrics, lineage and actions over a live platform. `createPlatform({ ..., ontologyApi:
true })` now returns that API as `platform.ontologyApi` for callers that want it.

### REST routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/ontology/schema` | Object types, link types, metrics and live action types. |
| POST | `/v1/ontology/query` | Filtered search: `{ type?, where?, order_by?, limit?, offset? }`. |
| GET | `/v1/ontology/neighbours?ref=&direction=&link_type=` | One-link neighbours. |
| POST | `/v1/ontology/traverse` | `{ ref, depth, direction?, link_types?, limit? }` breadth-first expansion. |
| POST | `/v1/ontology/paths` | `{ from, to, max_depth, direction?, link_types?, max_paths? }`. |
| GET | `/v1/ontology/metrics` | Governed metric definitions. |
| POST | `/v1/ontology/metrics/:name` | Compute a metric: `{ group_by?, where? }`. |
| GET | `/v1/ontology/lineage/impact?node=&direction=&max_depth=` | Downstream or upstream impact for a lineage node id. |
| GET | `/v1/ontology/actions?object_type=` | Live action types (optionally for one Object Type). |
| POST | `/v1/ontology/actions/:name/dry-run` | `{ target, params?, expected_version? }` — plan only. |
| POST | `/v1/ontology/actions/:name/apply` | Same body — commit all or nothing. |
| GET | `/v1/ontology/audit?target=` | The caller tenant's audit entries plus `head` and `chain` verification; requires `auditor` or `tenant_admin`. |
| GET | `/v1/ontology/tools` | MCP-style tool descriptors. |
| POST | `/v1/ontology/tools/call` | `{ name, arguments }` — MCP-style tool call. |

Errors: 400 for invalid input (with a `problems` list) and unknown query parameters/fields,
403 for policy or role denial, 404 for unknown objects/actions/nodes or unreadable targets,
409 for preconditions, 415 for a non-JSON POST, 422 for schema/action/lineage validation
failures, 405 for a wrong method.

### MCP-style tools

`GET /v1/ontology/tools` returns JSON Schema descriptors for:

- `ontology.describe` — schema, metrics and actions; call this first.
- `ontology.find` — typed search with ordering and paging.
- `ontology.neighbours`, `ontology.traverse`, `ontology.paths` — graph navigation.
- `ontology.metric` — compute a governed metric by name; never re-derive a metric.
- `ontology.lineage_impact` — what depends on a node, or what it depends on.
- `ontology_action.<name>` — one per live action type. Arguments are the action's params plus
  `target` and optional `dry_run`; **action tools dry-run by default**, and only
  `dry_run: false` commits.

`tools/call` responds with `{ tool, isError, content: [{ type: "text", text }], structuredContent }`
and the underlying HTTP status.

Security properties of the surface: the principal always comes from the verified session;
reads are permission-aware and tenant-scoped; PII columns are masked unless the caller holds
`pii_reader`; inputs are strictly validated (unknown fields and query parameters are refused);
audit saves and ontology snapshots are serialized so concurrent calls do not trip
compare-and-swap; a forked audit log is refused.

## 7. Extending the ontology

**Add or change an Object Type / Link Type** — register it on the schema; validation, version
bump and history are automatic:

```ts
schema.registerObjectType({
  name: "Device",
  description: "A device registered to an account.",
  primary_key: "id",
  properties: [{ name: "platform", kind: "string" }, { name: "serial", kind: "string", pii: true }],
  tags: { domain: "cumulus" },
});
```

**Add a metric or derived attribute** — define it against the schema; computation and
group-by are generic:

```ts
metrics.defineDerived({ object_type: "File", name: "size_gib", description: "File size in GiB.",
  expr: { op: "div", args: [{ prop: "size_bytes" }, { lit: 1073741824 }] }, unit: "GiB" });
metrics.define({ kind: "aggregate", name: "avg_size_bytes", description: "Mean file size.",
  object_type: "File", aggregation: "avg", property: "size_bytes", unit: "bytes" });
```

**Add an Action Type** — register it on an `ActionRegistry` bound to the schema; `ActionService`
enforces the policy, pre-conditions, dry-run and audit automatically. `httpStatusOf` and
`toolDescriptors()` pick it up with no further wiring.

**Record lineage** — add nodes and edges; acyclicity, sink/source rules and audit are enforced:

```ts
lineage.addNode({ kind: "consumer", name: "dashboard:billing" });
lineage.addEdge({ from: "metric:storage_bytes", to: "consumer:dashboard:billing", recorded_by: "data-platform" });
```

**Add a new agent tool or route** — extend `READ_TOOLS` / the `switch` in `callTool` and the
routing `switch` in `OntologyApi.handle` in `src/ontology-api.ts`. Keep inputs strictly
validated and return an `ApiResponse`; the HTTP layer needs no change.

**Persist** — pass `persist: { audit: ActionAuditStore, snapshots: OntologySnapshotStore }` to
`OntologyApi`, or construct the stores directly (`OntologySnapshotStore`, `ActionAuditStore`,
`LineageStore`) over the platform `ObjectStore`. Default keys: `ontology/snapshot.json`,
`ontology/action-audit.json`, `ontology/lineage.json`.

## 8. Tests

Run from `packages/data-platform`:

```
npm run typecheck   # tsc -p . --noEmit
npm test            # node --test --experimental-strip-types "src/**/*.test.ts"
```

Ontology suites: `ontology-registry.test.ts`, `ontology-metrics.test.ts`,
`ontology-query.test.ts`, `ontology-lineage.test.ts`, `ontology-actions.test.ts`,
`ontology-api.test.ts` (including HTTP integration tests over a real server), plus the earlier
`ontology-enhanced.test.ts`. They cover registry validation and versioning, link cardinality,
metrics and group-by, search/traversal/paths, persistence round-trips and checksum rejection,
lineage impact, action validation, policy denial, dry-run versus apply, audit-log immutability
and tamper detection, and the REST and tool surfaces.

## Postgres / Supabase persistence

`migrations/0002_ontology_state.sql` adds the `ontology_state` table (RLS enabled, key shape checked). `PgObjectStore` in `packages/data-platform/src/postgres.ts` implements `ObjectStore` and the compare-and-swap interface over it, so `OntologySnapshotStore`, `LineageStore` and `ActionAuditStore` persist to Postgres unchanged: `new ActionAuditStore(new PgObjectStore(client))`. Pass a single `pg`-compatible client. The append-only and fork-refusal checks of the audit store apply as on files.
