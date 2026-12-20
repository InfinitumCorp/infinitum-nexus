// © Infinitum Corporation®. All rights reserved.
/**
 * Ontology API: the read/query and governed-action surface for people and AI agents.
 *
 * One framework-free core (`OntologyApi`) serves two shapes:
 *
 *   REST (mounted by http.ts under /v1/ontology):
 *     GET  /v1/ontology/schema                         object types, link types, metrics, actions
 *     POST /v1/ontology/query                          filtered object search
 *     GET  /v1/ontology/neighbours?ref=&direction=&link_type=
 *     POST /v1/ontology/traverse                       depth-limited breadth-first expansion
 *     POST /v1/ontology/paths                          multi-hop paths between two objects
 *     GET  /v1/ontology/metrics                        governed metric definitions
 *     POST /v1/ontology/metrics/:name                  compute a metric (group-by, narrowing filters)
 *     GET  /v1/ontology/lineage/impact?node=&direction=&max_depth=
 *     GET  /v1/ontology/actions?object_type=           live action types
 *     POST /v1/ontology/actions/:name/dry-run          plan only; commits nothing
 *     POST /v1/ontology/actions/:name/apply            commit all changes or none
 *     GET  /v1/ontology/audit?target=                  tenant's action audit trail (auditor/tenant_admin)
 *     GET  /v1/ontology/tools                          MCP-style tool descriptors
 *     POST /v1/ontology/tools/call                     MCP-style tools/call {name, arguments}
 *
 *   MCP-style tools: `ontology.describe`, `ontology.find`, `ontology.neighbours`,
 *   `ontology.traverse`, `ontology.paths`, `ontology.metric`, `ontology.lineage_impact`,
 *   plus one `ontology_action.<name>` per live action type (dry-run unless `dry_run: false`).
 *
 * Security: the principal (tenant, subject, roles, attributes, agent id) always comes from the
 * caller's verified session, never from the request body. Every read is permission-aware
 * (row-level via Ontology.get), PII columns are masked unless the caller holds `pii_reader`,
 * inputs are validated strictly (unknown keys are refused), and every action attempt lands in
 * the hash-chained audit log.
 */
import { LINK_TYPES, OBJECT_TYPES, type LinkType, type ObjectType, type Ontology, type OntologyObject } from "./ontology.ts";
import { defaultRegistry, OntologySchemaError, type OntologyRegistry } from "./ontology-registry.ts";
import type { Catalog } from "./catalog.ts";
import { defaultMetrics, FILTER_OPS, type Filter, type MetricRegistry } from "./ontology-metrics.ts";
import { defaultLineage, LineageError, type LineageGraph } from "./ontology-lineage.ts";
import {
  findObjects,
  findPaths,
  MAX_DEPTH,
  MAX_LIMIT,
  MAX_PATHS,
  neighbours,
  OntologyQueryError,
  parseRef,
  QUERY_FILTER_OPS,
  traverse,
  type Direction,
  type PropertyFilter,
} from "./ontology-query.ts";
import { ActionError, ActionService, defaultActions, httpStatusOf, type ActionAuditLog, type ActionAuditStore, type ActionPrincipal, type ActionResult } from "./ontology-actions.ts";
import type { OntologySnapshotStore } from "./ontology-query.ts";

type Scalar = string | number | boolean | null;

export interface ApiResponse {
  status: number;
  body: unknown;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface OntologyApiOptions {
  ontology: Ontology;
  schema: OntologyRegistry;
  metrics: MetricRegistry;
  lineage: LineageGraph;
  actions: ActionService;
  /** Optional persistence: the audit log after every action call, the ontology after every commit. */
  persist?: { audit?: ActionAuditStore; snapshots?: OntologySnapshotStore };
}

/** A 400 with the list of problems. Thrown by the validators below, caught by `handle`. */
export class ApiInputError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`invalid request: ${problems.join("; ")}`);
    this.name = "ApiInputError";
    this.problems = problems;
  }
}

/** Roles that may read the tenant's action audit trail. */
export const AUDIT_ROLES = ["auditor", "tenant_admin"];

// ---------------------------------------------------------------- strict input helpers

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function obj(v: unknown, allowed: readonly string[], what = "body"): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) throw new ApiInputError([`${what} must be a JSON object`]);
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new ApiInputError(extra.map((k) => `unknown field ${JSON.stringify(k)}`));
  return v;
}

function str(v: unknown, name: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new ApiInputError([`${name} is required`]);
    return undefined;
  }
  if (typeof v !== "string") throw new ApiInputError([`${name} must be a string`]);
  if (v.length > (opts.max ?? 256)) throw new ApiInputError([`${name} is longer than ${opts.max ?? 256}`]);
  return v;
}

function int(v: unknown, name: string, min: number, max: number): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "string" && /^-?\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < min || n > max) throw new ApiInputError([`${name} must be an integer between ${min} and ${max}`]);
  return n;
}

function bool(v: unknown, name: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new ApiInputError([`${name} must be a boolean`]);
  return v;
}

function objectType(v: unknown, name = "type"): ObjectType | undefined {
  const s = str(v, name, { max: 64 });
  if (s === undefined) return undefined;
  if (!(OBJECT_TYPES as readonly string[]).includes(s)) throw new ApiInputError([`unknown object type ${JSON.stringify(s)}`]);
  return s as ObjectType;
}

function ref(v: unknown, name: string): string {
  const s = str(v, name, { required: true, max: 200 })!;
  try {
    parseRef(s);
  } catch {
    throw new ApiInputError([`${name} must be a "Type:id" reference`]);
  }
  return s;
}

function direction(v: unknown): Direction | undefined {
  const s = str(v, "direction", { max: 8 });
  if (s === undefined) return undefined;
  if (s !== "in" && s !== "out" && s !== "both") throw new ApiInputError(["direction must be in, out or both"]);
  return s;
}

function linkTypes(v: unknown): LinkType[] | undefined {
  if (v === undefined || v === null) return undefined;
  const arr = typeof v === "string" ? v.split(",").filter(Boolean) : v;
  if (!Array.isArray(arr) || arr.length > LINK_TYPES.length) throw new ApiInputError(["link_types must be a list of link types"]);
  for (const t of arr) if (typeof t !== "string" || !(LINK_TYPES as readonly string[]).includes(t)) throw new ApiInputError([`unknown link type ${JSON.stringify(t)}`]);
  return arr as LinkType[];
}

const isScalar = (v: unknown): v is Scalar => v === null || ["string", "number", "boolean"].includes(typeof v);

function filters<Op extends string>(v: unknown, ops: readonly Op[], what: string): { property: string; op: Op; value?: Scalar | Scalar[] }[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 32) throw new ApiInputError([`${what} must be a list of at most 32 filters`]);
  return v.map((f, i) => {
    const o = obj(f, ["property", "op", "value"], `${what}[${i}]`);
    const property = str(o.property, `${what}[${i}].property`, { required: true, max: 64 })!;
    const op = str(o.op, `${what}[${i}].op`, { required: true, max: 16 })! as Op;
    if (!ops.includes(op)) throw new ApiInputError([`${what}[${i}].op must be one of ${ops.join(", ")}`]);
    const value = o.value;
    if (value !== undefined && !isScalar(value) && !(Array.isArray(value) && value.length <= 256 && value.every(isScalar))) {
      throw new ApiInputError([`${what}[${i}].value must be a scalar or a list of scalars`]);
    }
    return { property, op, ...(value !== undefined ? { value: value as Scalar | Scalar[] } : {}) };
  });
}

function stringList(v: unknown, name: string, max: number): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  const arr = typeof v === "string" ? v.split(",").filter(Boolean) : v;
  if (!Array.isArray(arr) || arr.length > max || !arr.every((x) => typeof x === "string" && x.length <= 64)) throw new ApiInputError([`${name} must be a list of at most ${max} names`]);
  return arr as string[];
}

// ---------------------------------------------------------------- the API

const READ_TOOLS: ToolDescriptor[] = [
  {
    name: "ontology.describe",
    description: "Describe the governed ontology: object types and their properties, link types, metrics and action types. Call this first to learn where data lives and how metrics are defined.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "ontology.find",
    description: "Search objects the caller may read, with typed property filters, ordering and paging.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        type: { type: "string", enum: [...OBJECT_TYPES] },
        where: { type: "array", maxItems: 32, items: { type: "object", required: ["property", "op"], properties: { property: { type: "string" }, op: { type: "string", enum: [...QUERY_FILTER_OPS] }, value: {} } } },
        order_by: { type: "string", description: "Property, id or updated_at; prefix - for descending." },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
        offset: { type: "integer", minimum: 0 },
      },
    },
  },
  {
    name: "ontology.neighbours",
    description: "Objects one link away from a readable object.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ref"],
      properties: { ref: { type: "string", description: "Type:id" }, direction: { type: "string", enum: ["in", "out", "both"] }, link_types: { type: "array", items: { type: "string", enum: [...LINK_TYPES] } } },
    },
  },
  {
    name: "ontology.traverse",
    description: `Breadth-first expansion from an object, up to ${MAX_DEPTH} hops.`,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ref", "depth"],
      properties: {
        ref: { type: "string" },
        depth: { type: "integer", minimum: 1, maximum: MAX_DEPTH },
        direction: { type: "string", enum: ["in", "out", "both"] },
        link_types: { type: "array", items: { type: "string", enum: [...LINK_TYPES] } },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
      },
    },
  },
  {
    name: "ontology.paths",
    description: "Simple multi-hop paths between two objects, shortest first.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["from", "to", "max_depth"],
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        max_depth: { type: "integer", minimum: 1, maximum: MAX_DEPTH },
        direction: { type: "string", enum: ["in", "out", "both"] },
        link_types: { type: "array", items: { type: "string", enum: [...LINK_TYPES] } },
        max_paths: { type: "integer", minimum: 1, maximum: MAX_PATHS },
      },
    },
  },
  {
    name: "ontology.metric",
    description: "Compute a governed metric by its canonical definition over the objects the caller may read. Never re-derive a metric yourself.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name"],
      properties: {
        name: { type: "string" },
        group_by: { type: "array", maxItems: 4, items: { type: "string" } },
        where: { type: "array", maxItems: 32, items: { type: "object", required: ["property", "op"], properties: { property: { type: "string" }, op: { type: "string", enum: [...FILTER_OPS] }, value: {} } } },
      },
    },
  },
  {
    name: "ontology.lineage_impact",
    description: "Everything downstream of (or upstream of) a dataset, column, object type, property or metric in the lineage graph.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["node"],
      properties: { node: { type: "string", description: "Lineage node id, e.g. column:normalized.events.p_size_bytes" }, direction: { type: "string", enum: ["downstream", "upstream"] }, max_depth: { type: "integer", minimum: 1, maximum: 64 } },
    },
  },
];

export class OntologyApi {
  readonly ontology: Ontology;
  readonly schema: OntologyRegistry;
  readonly metrics: MetricRegistry;
  readonly lineage: LineageGraph;
  readonly actions: ActionService;
  private persist: OntologyApiOptions["persist"];
  /** Saves run one at a time so compare-and-swap writers never race each other. */
  private saving: Promise<void> = Promise.resolve();

  constructor(o: OntologyApiOptions) {
    this.ontology = o.ontology;
    this.schema = o.schema;
    this.metrics = o.metrics;
    this.lineage = o.lineage;
    this.actions = o.actions;
    this.persist = o.persist;
  }

  // ------------------------------------------------------------ helpers

  private mask(p: ActionPrincipal, o: OntologyObject): OntologyObject {
    if ((p.roles ?? []).includes("pii_reader")) return o;
    const pii = new Set((this.schema.objectType(o.type)?.properties ?? []).filter((x) => x.pii).map((x) => x.name));
    if (!pii.size) return o;
    const out = structuredClone(o);
    for (const k of Object.keys(out.properties)) if (pii.has(k) && out.properties[k] !== null) out.properties[k] = "[masked]";
    return out;
  }

  private async save(r: ActionResult): Promise<void> {
    const p = this.persist;
    if (!p) return;
    const run = this.saving.then(async () => {
      if (r.committed && p.snapshots) await p.snapshots.save(this.ontology);
      if (p.audit) await p.audit.save(this.actions.audit);
    });
    // Keep the chain alive after a failure; the caller still sees this one's error.
    this.saving = run.catch(() => {});
    await run;
  }

  // ------------------------------------------------------------ operations

  describe(): ApiResponse {
    return {
      status: 200,
      body: {
        object_types: this.schema.objectTypes(),
        link_types: this.schema.linkTypes(),
        metrics: this.metrics.metrics(),
        actions: this.actions.actions.list().filter((d) => !d.deprecated),
      },
    };
  }

  find(p: ActionPrincipal, input: unknown): ApiResponse {
    const b = obj(input, ["type", "where", "order_by", "limit", "offset"]);
    const type = objectType(b.type);
    const where = filters(b.where, QUERY_FILTER_OPS, "where") as PropertyFilter[] | undefined;
    const orderBy = str(b.order_by, "order_by", { max: 64 });
    const limit = int(b.limit, "limit", 1, MAX_LIMIT);
    const offset = int(b.offset, "offset", 0, 1_000_000);
    const r = findObjects(this.ontology, p, { ...(type ? { type } : {}), ...(where ? { where } : {}), ...(orderBy ? { orderBy } : {}), ...(limit ? { limit } : {}), ...(offset ? { offset } : {}) });
    return { status: 200, body: { total: r.total, objects: r.objects.map((o) => this.mask(p, o)) } };
  }

  neighbours(p: ActionPrincipal, input: unknown): ApiResponse {
    const b = obj(input, ["ref", "direction", "link_types"]);
    const start = ref(b.ref, "ref");
    const dir = direction(b.direction);
    const lt = linkTypes(b.link_types);
    const rows = neighbours(this.ontology, p, start, { ...(dir ? { direction: dir } : {}), ...(lt ? { linkTypes: lt } : {}) });
    return { status: 200, body: { neighbours: rows.map((n) => ({ ...n, object: this.mask(p, n.object) })) } };
  }

  traverse(p: ActionPrincipal, input: unknown): ApiResponse {
    const b = obj(input, ["ref", "depth", "direction", "link_types", "limit"]);
    const start = ref(b.ref, "ref");
    const depth = int(b.depth, "depth", 1, MAX_DEPTH);
    if (depth === undefined) throw new ApiInputError(["depth is required"]);
    const dir = direction(b.direction);
    const lt = linkTypes(b.link_types);
    const limit = int(b.limit, "limit", 1, MAX_LIMIT);
    const hits = traverse(this.ontology, p, start, depth, { ...(dir ? { direction: dir } : {}), ...(lt ? { linkTypes: lt } : {}), ...(limit ? { limit } : {}) });
    return { status: 200, body: { hits: hits.map((h) => ({ ...h, object: this.mask(p, h.object) })) } };
  }

  paths(p: ActionPrincipal, input: unknown): ApiResponse {
    const b = obj(input, ["from", "to", "max_depth", "direction", "link_types", "max_paths"]);
    const from = ref(b.from, "from");
    const to = ref(b.to, "to");
    const maxDepth = int(b.max_depth, "max_depth", 1, MAX_DEPTH);
    if (maxDepth === undefined) throw new ApiInputError(["max_depth is required"]);
    const dir = direction(b.direction);
    const lt = linkTypes(b.link_types);
    const maxPaths = int(b.max_paths, "max_paths", 1, MAX_PATHS);
    const paths = findPaths(this.ontology, p, from, to, maxDepth, { ...(dir ? { direction: dir } : {}), ...(lt ? { linkTypes: lt } : {}), ...(maxPaths ? { maxPaths } : {}) });
    return { status: 200, body: { paths } };
  }

  metricDefs(): ApiResponse {
    return { status: 200, body: { metrics: this.metrics.metrics() } };
  }

  metric(p: ActionPrincipal, input: unknown): ApiResponse {
    const b = obj(input, ["name", "group_by", "where"]);
    const name = str(b.name, "name", { required: true, max: 64 })!;
    if (!this.metrics.metric(name)) return { status: 404, body: { error: `unknown metric ${name}` } };
    const group_by = stringList(b.group_by, "group_by", 4);
    const where = filters(b.where, FILTER_OPS, "where") as Filter[] | undefined;
    return { status: 200, body: this.metrics.compute(this.ontology, p, name, { ...(group_by ? { group_by } : {}), ...(where ? { where } : {}) }) };
  }

  lineageImpact(input: unknown): ApiResponse {
    const b = obj(input, ["node", "direction", "max_depth"]);
    const node = str(b.node, "node", { required: true, max: 256 })!;
    const dir = str(b.direction, "direction", { max: 16 });
    if (dir !== undefined && dir !== "downstream" && dir !== "upstream") throw new ApiInputError(["direction must be downstream or upstream"]);
    const max_depth = int(b.max_depth, "max_depth", 1, 64);
    if (!this.lineage.node(node)) return { status: 404, body: { error: `unknown lineage node ${node}` } };
    return { status: 200, body: this.lineage.impact(node, { ...(dir ? { direction: dir } : {}), ...(max_depth ? { max_depth } : {}) }) };
  }

  actionList(input: unknown): ApiResponse {
    const b = obj(input, ["object_type"]);
    const t = objectType(b.object_type, "object_type");
    return { status: 200, body: { actions: this.actions.actions.list(t).filter((d) => !d.deprecated) } };
  }

  /** Runs an action as a dry-run or a commit. `params` are the action's typed parameters. */
  async runAction(p: ActionPrincipal, name: string, input: unknown, mode: "dry_run" | "apply"): Promise<ApiResponse> {
    const b = obj(input, ["target", "params", "expected_version"]);
    const target = str(b.target, "target", { required: true, max: 128 })!;
    const params = b.params === undefined ? {} : b.params;
    if (!isObj(params)) throw new ApiInputError(["params must be a JSON object"]);
    const expectedVersion = int(b.expected_version, "expected_version", 1, 1_000_000);
    const r = mode === "apply" ? this.actions.apply(p, name, target, params, expectedVersion !== undefined ? { expectedVersion } : {}) : this.actions.dryRun(p, name, target, params);
    await this.save(r);
    return { status: httpStatusOf(r.status), body: r };
  }

  auditTrail(p: ActionPrincipal, input: unknown): ApiResponse {
    const b = obj(input, ["target"]);
    if (!(p.roles ?? []).some((r) => AUDIT_ROLES.includes(r))) return { status: 403, body: { error: `requires one of the roles: ${AUDIT_ROLES.join(", ")}` } };
    const target = str(b.target, "target", { max: 200 });
    const entries = this.actions.audit.list({ tenant_id: p.tenant_id, ...(target ? { target } : {}) });
    return { status: 200, body: { head: this.actions.audit.head(), chain: this.actions.audit.verify(), entries } };
  }

  // ------------------------------------------------------------ MCP-style tools

  tools(): ToolDescriptor[] {
    return [...READ_TOOLS.map((t) => structuredClone(t)), ...this.actions.actions.toolDescriptors()];
  }

  /**
   * MCP-style tools/call. Returns `{ content, structuredContent, isError }` and the HTTP
   * status of the underlying operation. Action tools default to a dry-run.
   */
  async callTool(p: ActionPrincipal, name: unknown, args: unknown): Promise<ApiResponse> {
    const tool = str(name, "name", { required: true, max: 128 })!;
    let r: ApiResponse;
    if (tool.startsWith("ontology_action.")) {
      const action = tool.slice("ontology_action.".length);
      if (!this.actions.actions.get(action) || this.actions.actions.get(action)!.deprecated) r = { status: 404, body: { error: `unknown tool ${tool}` } };
      else {
        const a = args === undefined || args === null ? {} : args;
        if (!isObj(a)) throw new ApiInputError(["arguments must be a JSON object"]);
        const { target, dry_run, ...params } = a;
        const dry = bool(dry_run, "dry_run") ?? true;
        r = await this.runAction(p, action, { target, params }, dry ? "dry_run" : "apply");
      }
    } else {
      switch (tool) {
        case "ontology.describe":
          obj(args, []);
          r = this.describe();
          break;
        case "ontology.find":
          r = this.find(p, args);
          break;
        case "ontology.neighbours":
          r = this.neighbours(p, args);
          break;
        case "ontology.traverse":
          r = this.traverse(p, args);
          break;
        case "ontology.paths":
          r = this.paths(p, args);
          break;
        case "ontology.metric":
          r = this.metric(p, args);
          break;
        case "ontology.lineage_impact":
          r = this.lineageImpact(args);
          break;
        default:
          r = { status: 404, body: { error: `unknown tool ${tool}` } };
      }
    }
    const isError = r.status >= 400;
    return { status: r.status, body: { tool, isError, content: [{ type: "text", text: JSON.stringify(r.body) }], structuredContent: r.body } };
  }

  // ------------------------------------------------------------ routing

  /**
   * Routes a request under /v1/ontology. Returns null when the path is not an ontology route.
   * `query` is the URL's search params (GET), `body` the parsed JSON body (POST).
   */
  async handle(p: ActionPrincipal, method: string, path: string, query: URLSearchParams, body: unknown): Promise<ApiResponse | null> {
    if (!path.startsWith("/v1/ontology/")) return null;
    const sub = path.slice("/v1/ontology".length);
    const q = (keys: string[]) => Object.fromEntries(keys.filter((k) => query.has(k)).map((k) => [k, query.get(k)]));
    const unknownQuery = (keys: string[]) => [...query.keys()].filter((k) => !keys.includes(k));
    try {
      const get = (keys: string[], fn: (input: Record<string, unknown>) => ApiResponse | Promise<ApiResponse>) => {
        if (method !== "GET") return { status: 405, body: { error: "method not allowed" } };
        const extra = unknownQuery(keys);
        if (extra.length) throw new ApiInputError(extra.map((k) => `unknown query parameter ${JSON.stringify(k)}`));
        return fn(q(keys));
      };
      const post = (fn: () => ApiResponse | Promise<ApiResponse>) => (method === "POST" ? fn() : { status: 405, body: { error: "method not allowed" } });
      switch (sub) {
        case "/schema":
          return await get([], () => this.describe());
        case "/query":
          return await post(() => this.find(p, body));
        case "/neighbours":
          return await get(["ref", "direction", "link_type"], (i) => this.neighbours(p, { ref: i.ref, direction: i.direction, link_types: i.link_type }));
        case "/traverse":
          return await post(() => this.traverse(p, body));
        case "/paths":
          return await post(() => this.paths(p, body));
        case "/metrics":
          return await get([], () => this.metricDefs());
        case "/lineage/impact":
          return await get(["node", "direction", "max_depth"], (i) => this.lineageImpact(i));
        case "/actions":
          return await get(["object_type"], (i) => this.actionList(i));
        case "/audit":
          return await get(["target"], (i) => this.auditTrail(p, i));
        case "/tools":
          return await get([], () => ({ status: 200, body: { tools: this.tools() } }));
        case "/tools/call":
          return await post(() => {
            const b = obj(body, ["name", "arguments"]);
            return this.callTool(p, b.name, b.arguments);
          });
      }
      const m = /^\/metrics\/([a-z][a-z0-9_]{0,63})$/.exec(sub);
      if (m) return await post(() => this.metric(p, { ...obj(body, ["group_by", "where"]), name: m[1] }));
      const a = /^\/actions\/([a-z][a-z0-9_.]{0,127})\/(dry-run|apply)$/.exec(sub);
      if (a) return await post(() => this.runAction(p, a[1]!, body, a[2] === "apply" ? "apply" : "dry_run"));
      return { status: 404, body: { error: "not found" } };
    } catch (err) {
      if (err instanceof ApiInputError) return { status: 400, body: { error: "invalid request", problems: err.problems } };
      if (err instanceof OntologyQueryError) return { status: 400, body: { error: err.message } };
      if (err instanceof OntologySchemaError || err instanceof ActionError || err instanceof LineageError) return { status: 422, body: { error: err.message, problems: err.problems } };
      throw err;
    }
  }
}

/**
 * Builds the API over a platform's live ontology and catalog with the governed default
 * schema, metrics, lineage and actions. Pass `audit` (e.g. from ActionAuditStore.load())
 * to continue an existing hash chain.
 */
export function createOntologyApi(
  p: { ontology: Ontology; catalog: Catalog },
  opts: { clock?: () => Date; audit?: ActionAuditLog; persist?: OntologyApiOptions["persist"] } = {},
): OntologyApi {
  const clock = opts.clock ? { clock: opts.clock } : {};
  const schema = defaultRegistry(clock);
  const metrics = defaultMetrics(schema, clock);
  const lineage = defaultLineage({ catalog: p.catalog, schema, metrics }, clock);
  const actions = new ActionService({ actions: defaultActions(schema, clock), ontology: p.ontology, ...(opts.audit ? { audit: opts.audit } : {}), ...clock });
  return new OntologyApi({ ontology: p.ontology, schema, metrics, lineage, actions, ...(opts.persist ? { persist: opts.persist } : {}) });
}
