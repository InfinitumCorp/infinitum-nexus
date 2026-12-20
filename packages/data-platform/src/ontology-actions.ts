// © Infinitum Corporation®. All rights reserved.
/**
 * Governed Action Types for the Infinitum Ontology.
 *
 * An Action Type is a declarative, versioned change that people and AI agents may make to
 * objects of one Object Type: typed parameters, pre-conditions, a policy (RBAC roles,
 * ABAC attributes, row-level ownership/readability, a classification ceiling and
 * column-level write grants) and a list of effects (set a property, add or remove a
 * reader, add or remove a link, delete the object).
 *
 * Every request is planned first. A plan is computed without touching the ontology and
 * holds the exact property and link changes, the before/after images (with PII columns
 * masked for callers without the `pii_reader` role) and every reason it was refused.
 * `dryRun` returns the plan and commits nothing; `apply` re-plans, validates the after
 * image and every new link against the governed schema, and only then mutates.
 *
 * Every outcome (dry run, applied, denied, rejected) is appended to an ActionAuditLog:
 * append-only, frozen entries, each carrying the SHA-256 of the previous one, so any
 * edit, removal or reordering breaks `verify()`. ActionAuditStore persists the log to the
 * platform ObjectStore with compare-and-swap and refuses any save that is not a pure
 * append to what is stored.
 *
 * `toolDescriptors()` exposes each action as an MCP-style tool with a JSON Schema input,
 * so agents call the same governed path as the HTTP API.
 */
import { createHash } from "node:crypto";
import { CLASSIFICATIONS, classificationRank, type Classification } from "./envelope.ts";
import { LINK_TYPES, OBJECT_TYPES, type Link, type LinkType, type ObjectType, type Ontology, type OntologyObject, type Viewer } from "./ontology.ts";
import { OntologySchemaError, type OntologyRegistry, type PropertyKind } from "./ontology-registry.ts";
import { matches, parseRef, QUERY_FILTER_OPS, refOf, type PropertyFilter } from "./ontology-query.ts";
import { isConditional, PreconditionFailed, type ObjectStore } from "./storage.ts";

type Scalar = string | number | boolean | null;

export class ActionError extends Error {
  readonly problems: string[];
  constructor(message: string, problems: string[] = []) {
    super(problems.length ? `${message}: ${problems.join("; ")}` : message);
    this.name = "ActionError";
    this.problems = problems;
  }
}

// ---------------------------------------------------------------- specs

export type ParamKind = PropertyKind | "object_ref";

export interface ActionParamSpec {
  name: string;
  kind: ParamKind;
  required?: boolean;
  nullable?: boolean;
  values?: string[];
  min?: number;
  max?: number;
  max_length?: number;
  /** For object_ref: the allowed object types. */
  ref_types?: ObjectType[];
  /** Personal data: redacted from the audit log. */
  pii?: boolean;
  description?: string;
}

/** A value an effect writes: a parameter, a literal or the caller's subject id. */
export type ValueSource = { param: string } | { value: Scalar } | { actor: true };

export type ActionEffect =
  | { kind: "set_property"; property: string; from: ValueSource }
  | { kind: "add_reader"; from: ValueSource }
  | { kind: "remove_reader"; from: ValueSource }
  /** `other` resolves to a `Type:id` ref; `direction: "out"` means target -> other. */
  | { kind: "add_link"; link_type: LinkType; other: ValueSource; direction?: "out" | "in" }
  | { kind: "remove_link"; link_type: LinkType; other: ValueSource; direction?: "out" | "in" }
  | { kind: "delete_object" };

export interface AttributeRule {
  attribute: string;
  op: "eq" | "ne" | "in";
  value: Scalar | Scalar[];
}

export interface ActionPolicy {
  /** RBAC: the caller needs at least one of these roles. Empty or absent = any member. */
  roles?: string[];
  /** Row-level: only the object's owner (or a role in `owner_override_roles`). */
  require_owner?: boolean;
  owner_override_roles?: string[];
  /** ABAC: the target's classification must be at most this. */
  max_classification?: Classification;
  /** ABAC: every rule must hold for the caller's attributes. */
  attributes?: AttributeRule[];
  /** Column-level: writing a property needs one of these roles. */
  column_roles?: Record<string, string[]>;
}

export interface ActionTypeSpec {
  name: string;
  description: string;
  object_type: ObjectType;
  params: ActionParamSpec[];
  /** Every condition must hold on the target before the action may run. */
  preconditions?: PropertyFilter[];
  policy?: ActionPolicy;
  effects: ActionEffect[];
  tags?: Record<string, string>;
}

export interface ActionTypeDef extends ActionTypeSpec {
  version: number;
  registered_at: string;
  updated_at: string;
  deprecated?: { since: string; reason: string };
}

/** Who is acting: a verified viewer plus roles and attributes from authoritative records. */
export interface ActionPrincipal extends Viewer {
  roles?: string[];
  attributes?: Record<string, Scalar>;
  /** "human" or an agent id, recorded in the audit log. */
  agent?: string;
}

// ---------------------------------------------------------------- canonical JSON / hashing

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}

const IDENT = /^[a-z][a-z0-9_]{0,62}(\.[a-z][a-z0-9_]{0,62}){0,3}$/;
const PARAM = /^[a-z][a-z0-9_]{0,62}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const EFFECT_KINDS = ["set_property", "add_reader", "remove_reader", "add_link", "remove_link", "delete_object"];
/** Fields an action may never write directly: identity, tenancy and governance. */
const RESERVED = new Set(["id", "tenant_id", "owner", "classification", "readers", "updated_at", "source_events"]);

// ---------------------------------------------------------------- registry

export interface ActionRegistrySnapshot {
  format: "infinitum.ontology.actions/v1";
  actions: ActionTypeDef[];
}

export class ActionRegistry {
  private defs = new Map<string, ActionTypeDef>();
  readonly schema: OntologyRegistry;
  private clock: () => Date;

  constructor(schema: OntologyRegistry, opts: { clock?: () => Date } = {}) {
    this.schema = schema;
    this.clock = opts.clock ?? (() => new Date());
  }

  validate(spec: ActionTypeSpec): string[] {
    const p: string[] = [];
    if (!spec || typeof spec !== "object") return ["spec must be an object"];
    if (typeof spec.name !== "string" || !IDENT.test(spec.name)) p.push(`invalid action name ${JSON.stringify(spec.name)}`);
    if (typeof spec.description !== "string" || !spec.description.trim()) p.push("description is required");
    const ot = this.schema.objectType(spec.object_type);
    if (!ot) {
      p.push(`object type ${spec.object_type} is not registered`);
      return p;
    }
    if (ot.deprecated) p.push(`object type ${spec.object_type} is deprecated`);
    const props = new Map(ot.properties.map((x) => [x.name, x]));
    const params = new Map<string, ActionParamSpec>();
    for (const prm of spec.params ?? []) {
      if (!prm || typeof prm.name !== "string" || !PARAM.test(prm.name)) {
        p.push(`invalid parameter name ${JSON.stringify(prm?.name)}`);
        continue;
      }
      if (params.has(prm.name)) p.push(`duplicate parameter ${prm.name}`);
      params.set(prm.name, prm);
      if (!["string", "number", "integer", "boolean", "timestamp", "enum", "object_ref"].includes(prm.kind)) p.push(`parameter ${prm.name}: unknown kind ${prm.kind}`);
      if (prm.kind === "enum" && !(prm.values?.length)) p.push(`parameter ${prm.name}: enum needs values`);
      if (prm.kind === "object_ref" && prm.ref_types?.some((t) => !(OBJECT_TYPES as readonly string[]).includes(t))) p.push(`parameter ${prm.name}: unknown ref type`);
      if (prm.min !== undefined && prm.max !== undefined && prm.min > prm.max) p.push(`parameter ${prm.name}: min > max`);
    }
    const src = (s: ValueSource, where: string): void => {
      if (!s || typeof s !== "object") p.push(`${where}: missing value source`);
      else if ("param" in s) {
        if (!params.has(s.param)) p.push(`${where}: unknown parameter ${s.param}`);
      } else if (!("value" in s) && !("actor" in s)) p.push(`${where}: value source must be param, value or actor`);
    };
    if (!Array.isArray(spec.effects) || !spec.effects.length) p.push("at least one effect is required");
    for (const [i, e] of (spec.effects ?? []).entries()) {
      const w = `effect ${i} (${e?.kind})`;
      if (!e || !EFFECT_KINDS.includes(e.kind)) {
        p.push(`effect ${i}: unknown kind`);
        continue;
      }
      if (e.kind === "set_property") {
        if (RESERVED.has(e.property)) p.push(`${w}: ${e.property} is reserved`);
        else if (ot.strict && !props.has(e.property)) p.push(`${w}: ${e.property} is not a property of ${ot.name}`);
        src(e.from, w);
        const ps = props.get(e.property);
        if (ps && "param" in e.from) {
          const prm = params.get(e.from.param);
          if (prm && prm.kind !== ps.kind && !(prm.kind === "integer" && ps.kind === "number")) p.push(`${w}: parameter ${prm.name} is ${prm.kind} but ${e.property} is ${ps.kind}`);
        }
      } else if (e.kind === "add_reader" || e.kind === "remove_reader") src(e.from, w);
      else if (e.kind === "add_link" || e.kind === "remove_link") {
        if (!(LINK_TYPES as readonly string[]).includes(e.link_type) || !this.schema.linkType(e.link_type)) p.push(`${w}: link type ${e.link_type} is not registered`);
        else {
          const lt = this.schema.linkType(e.link_type)!;
          const side = (e.direction ?? "out") === "out" ? lt.from : lt.to;
          if (!side.includes(spec.object_type)) p.push(`${w}: ${spec.object_type} cannot be the ${(e.direction ?? "out") === "out" ? "source" : "target"} of ${e.link_type}`);
        }
        src(e.other, w);
      }
    }
    if ((spec.effects ?? []).some((e) => e?.kind === "delete_object") && spec.effects.length > 1) p.push("delete_object must be the only effect");
    for (const c of spec.preconditions ?? []) {
      if (!c || typeof c.property !== "string" || !QUERY_FILTER_OPS.includes(c.op)) p.push(`invalid precondition ${JSON.stringify(c)}`);
    }
    const pol = spec.policy ?? {};
    if (pol.max_classification && !CLASSIFICATIONS.includes(pol.max_classification)) p.push(`unknown classification ${pol.max_classification}`);
    for (const a of pol.attributes ?? []) if (!a || !a.attribute || !["eq", "ne", "in"].includes(a.op)) p.push(`invalid attribute rule ${JSON.stringify(a)}`);
    return p;
  }

  register(spec: ActionTypeSpec): ActionTypeDef {
    const p = this.validate(spec);
    if (p.length) throw new ActionError(`invalid action type ${spec?.name}`, p);
    const now = this.clock().toISOString();
    const prev = this.defs.get(spec.name);
    const body = structuredClone(spec);
    if (prev) {
      const { version, registered_at, updated_at, deprecated, ...prevSpec } = prev;
      void version, registered_at, updated_at, deprecated;
      if (canonical(prevSpec) === canonical(body)) return structuredClone(prev);
      const def: ActionTypeDef = { ...body, version: prev.version + 1, registered_at: prev.registered_at, updated_at: now };
      this.defs.set(spec.name, def);
      return structuredClone(def);
    }
    const def: ActionTypeDef = { ...body, version: 1, registered_at: now, updated_at: now };
    this.defs.set(spec.name, def);
    return structuredClone(def);
  }

  deprecate(name: string, reason: string): ActionTypeDef {
    const d = this.defs.get(name);
    if (!d) throw new ActionError(`unknown action ${name}`);
    d.deprecated = { since: this.clock().toISOString(), reason };
    d.updated_at = d.deprecated.since;
    return structuredClone(d);
  }

  get(name: string): ActionTypeDef | undefined {
    const d = this.defs.get(name);
    return d && structuredClone(d);
  }

  list(objectType?: ObjectType): ActionTypeDef[] {
    return [...this.defs.values()].filter((d) => !objectType || d.object_type === objectType).sort((a, b) => a.name.localeCompare(b.name)).map((d) => structuredClone(d));
  }

  toJSON(): ActionRegistrySnapshot {
    return { format: "infinitum.ontology.actions/v1", actions: this.list() };
  }

  static fromJSON(snap: ActionRegistrySnapshot, schema: OntologyRegistry, opts: { clock?: () => Date } = {}): ActionRegistry {
    if (!snap || snap.format !== "infinitum.ontology.actions/v1" || !Array.isArray(snap.actions)) throw new ActionError("not an action registry snapshot");
    const r = new ActionRegistry(schema, opts);
    for (const d of snap.actions) {
      const { version, registered_at, updated_at, deprecated, ...spec } = d;
      const p = r.validate(spec);
      if (p.length) throw new ActionError(`invalid action type ${spec.name} in snapshot`, p);
      r.defs.set(spec.name, { ...structuredClone(spec), version, registered_at, updated_at, ...(deprecated ? { deprecated: { ...deprecated } } : {}) });
    }
    return r;
  }

  /** MCP-style tool descriptors, one per live action, with a JSON Schema input. */
  toolDescriptors(): { name: string; description: string; inputSchema: Record<string, unknown> }[] {
    return this.list()
      .filter((d) => !d.deprecated)
      .map((d) => {
        const properties: Record<string, unknown> = {
          target: { type: "string", description: `The ${d.object_type} id to act on.` },
          dry_run: { type: "boolean", description: "Plan only; commit nothing. Default true." },
        };
        for (const prm of d.params) properties[prm.name] = paramSchema(prm);
        return {
          name: `ontology_action.${d.name}`,
          description: `${d.description} (acts on ${d.object_type}; v${d.version})`,
          inputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["target", ...d.params.filter((x) => x.required).map((x) => x.name)],
            properties,
          },
        };
      });
  }
}

function paramSchema(p: ActionParamSpec): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  switch (p.kind) {
    case "integer":
      s.type = "integer";
      break;
    case "number":
      s.type = "number";
      break;
    case "boolean":
      s.type = "boolean";
      break;
    case "enum":
      s.type = "string";
      s.enum = p.values;
      break;
    case "timestamp":
      s.type = "string";
      s.format = "date-time";
      break;
    case "object_ref":
      s.type = "string";
      s.pattern = `^(${(p.ref_types ?? OBJECT_TYPES).join("|")}):.+$`;
      break;
    default:
      s.type = "string";
  }
  if (p.min !== undefined) s.minimum = p.min;
  if (p.max !== undefined) s.maximum = p.max;
  if (p.max_length !== undefined) s.maxLength = p.max_length;
  if (p.nullable) s.type = [s.type, "null"];
  if (p.description) s.description = p.description;
  return s;
}

// ---------------------------------------------------------------- audit log

export type AuditOutcome = "dry_run" | "applied" | "denied" | "rejected";

export interface ActionAuditEntry {
  seq: number;
  at: string;
  tenant_id: string;
  actor: string;
  agent: string;
  action: string;
  action_version: number | null;
  target: string;
  outcome: AuditOutcome;
  /** Parameters with PII parameters replaced by a SHA-256 digest. */
  params: Record<string, Scalar>;
  changes: PlannedChange[];
  reasons: string[];
  prev_hash: string;
  hash: string;
}

export const GENESIS_HASH = "0".repeat(64);

function entryHash(e: Omit<ActionAuditEntry, "hash">): string {
  return sha256(canonical(e));
}

export class ActionAuditLog {
  private entries: ActionAuditEntry[] = [];

  append(e: Omit<ActionAuditEntry, "seq" | "prev_hash" | "hash">): ActionAuditEntry {
    const prev = this.entries.at(-1);
    const body = { ...structuredClone(e), seq: this.entries.length, prev_hash: prev?.hash ?? GENESIS_HASH };
    const entry = deepFreeze({ ...body, hash: entryHash(body) });
    this.entries.push(entry);
    return entry;
  }

  /** Frozen entries; the array is a copy, so pushing to it changes nothing. */
  list(filter: { tenant_id?: string; target?: string } = {}): ActionAuditEntry[] {
    return this.entries.filter((e) => (!filter.tenant_id || e.tenant_id === filter.tenant_id) && (!filter.target || e.target === filter.target));
  }

  get length(): number {
    return this.entries.length;
  }

  head(): string {
    return this.entries.at(-1)?.hash ?? GENESIS_HASH;
  }

  /** Re-derives every hash. Returns the first broken sequence number, or null when intact. */
  static verifyEntries(entries: readonly ActionAuditEntry[]): { ok: true } | { ok: false; at: number; reason: string } {
    let prev = GENESIS_HASH;
    for (let i = 0; i < entries.length; i++) {
      const { hash, ...body } = entries[i]!;
      if (body.seq !== i) return { ok: false, at: i, reason: "sequence gap" };
      if (body.prev_hash !== prev) return { ok: false, at: i, reason: "broken chain" };
      if (entryHash(body) !== hash) return { ok: false, at: i, reason: "hash mismatch" };
      prev = hash;
    }
    return { ok: true };
  }

  verify(): { ok: true } | { ok: false; at: number; reason: string } {
    return ActionAuditLog.verifyEntries(this.entries);
  }

  toJSON(): { format: "infinitum.ontology.audit/v1"; head: string; entries: ActionAuditEntry[] } {
    return { format: "infinitum.ontology.audit/v1", head: this.head(), entries: this.entries.map((e) => structuredClone(e)) };
  }

  static fromJSON(snap: unknown): ActionAuditLog {
    const s = snap as { format?: string; head?: string; entries?: ActionAuditEntry[] };
    if (!s || s.format !== "infinitum.ontology.audit/v1" || !Array.isArray(s.entries)) throw new ActionError("not an audit log snapshot");
    const v = ActionAuditLog.verifyEntries(s.entries);
    if (!v.ok) throw new ActionError(`audit log is corrupt at entry ${v.at}: ${v.reason}`);
    if ((s.entries.at(-1)?.hash ?? GENESIS_HASH) !== s.head) throw new ActionError("audit log head does not match its last entry");
    const log = new ActionAuditLog();
    log.entries = s.entries.map((e) => deepFreeze(structuredClone(e)));
    return log;
  }
}

/** Persists an audit log to an ObjectStore. Saves must be pure appends to what is stored. */
export class ActionAuditStore {
  private store: ObjectStore;
  readonly key: string;
  constructor(store: ObjectStore, key = "ontology/action-audit.json") {
    this.store = store;
    this.key = key;
  }

  private async read(): Promise<{ log: ActionAuditLog; etag: string | null } | { log: undefined; etag: string | null }> {
    let bytes: Uint8Array | undefined;
    let etag: string | null = null;
    if (isConditional(this.store)) {
      const got = await this.store.getWithEtag(this.key);
      bytes = got?.bytes;
      etag = got?.etag ?? null;
    } else bytes = await this.store.get(this.key);
    if (!bytes) return { log: undefined, etag };
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new ActionError("stored audit log is not valid JSON");
    }
    return { log: ActionAuditLog.fromJSON(parsed), etag };
  }

  async load(): Promise<ActionAuditLog> {
    return (await this.read()).log ?? new ActionAuditLog();
  }

  async save(log: ActionAuditLog): Promise<void> {
    const cur = await this.read();
    const mine = log.list();
    if (cur.log) {
      const stored = cur.log.list();
      if (stored.length > mine.length || stored.some((e, i) => e.hash !== mine[i]!.hash)) {
        throw new PreconditionFailed(`audit log at ${this.key} is not a prefix of the log being saved; refusing to rewrite history`);
      }
    }
    const bytes = new TextEncoder().encode(JSON.stringify(log.toJSON()));
    if (isConditional(this.store)) await this.store.putIf(this.key, bytes, cur.etag);
    else await this.store.put(this.key, bytes);
  }
}

// ---------------------------------------------------------------- planning and execution

export type PlannedChange =
  | { kind: "set_property"; property: string; before: Scalar | undefined; after: Scalar }
  | { kind: "add_reader" | "remove_reader"; subject: string }
  | { kind: "add_link" | "remove_link"; link: Link }
  | { kind: "delete_object" };

export type PlanStatus = "ok" | "not_found" | "forbidden" | "invalid" | "precondition_failed";

export interface ActionPlan {
  status: PlanStatus;
  action: string;
  action_version: number | null;
  target: string;
  params: Record<string, Scalar>;
  changes: PlannedChange[];
  /** Images of the target with PII columns masked for callers without `pii_reader`. */
  before?: OntologyObject;
  after?: OntologyObject | null;
  reasons: string[];
}

export interface ActionResult extends ActionPlan {
  committed: boolean;
  audit: ActionAuditEntry;
}

/** HTTP status for a plan status. */
export function httpStatusOf(s: PlanStatus): number {
  return { ok: 200, not_found: 404, forbidden: 403, invalid: 422, precondition_failed: 409 }[s];
}

export class ActionService {
  readonly actions: ActionRegistry;
  readonly ontology: Ontology;
  readonly audit: ActionAuditLog;
  private clock: () => Date;

  constructor(opts: { actions: ActionRegistry; ontology: Ontology; audit?: ActionAuditLog; clock?: () => Date }) {
    this.actions = opts.actions;
    this.ontology = opts.ontology;
    this.audit = opts.audit ?? new ActionAuditLog();
    this.clock = opts.clock ?? (() => new Date());
  }

  private coerce(spec: ActionParamSpec, raw: unknown, tenant: string): { v?: Scalar; err?: string } {
    const n = spec.name;
    if (raw === undefined) return spec.required ? { err: `${n} is required` } : {};
    if (raw === null) return spec.nullable ? { v: null } : { err: `${n} must not be null` };
    switch (spec.kind) {
      case "string":
        if (typeof raw !== "string") return { err: `${n} must be a string` };
        if (raw.length > (spec.max_length ?? 1024)) return { err: `${n} is longer than ${spec.max_length ?? 1024}` };
        return { v: raw };
      case "number":
      case "integer": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) return { err: `${n} must be a finite number` };
        if (spec.kind === "integer" && !Number.isSafeInteger(raw)) return { err: `${n} must be an integer` };
        if (spec.min !== undefined && raw < spec.min) return { err: `${n} must be >= ${spec.min}` };
        if (spec.max !== undefined && raw > spec.max) return { err: `${n} must be <= ${spec.max}` };
        return { v: raw };
      }
      case "boolean":
        return typeof raw === "boolean" ? { v: raw } : { err: `${n} must be a boolean` };
      case "timestamp":
        return typeof raw === "string" && ISO.test(raw) && !Number.isNaN(Date.parse(raw)) ? { v: raw } : { err: `${n} must be an ISO-8601 timestamp` };
      case "enum":
        return typeof raw === "string" && (spec.values ?? []).includes(raw) ? { v: raw } : { err: `${n} must be one of ${(spec.values ?? []).join(", ")}` };
      case "object_ref": {
        if (typeof raw !== "string") return { err: `${n} must be a "Type:id" reference` };
        let r: { type: ObjectType; id: string };
        try {
          r = parseRef(raw);
        } catch {
          return { err: `${n} must be a "Type:id" reference` };
        }
        if (spec.ref_types && !spec.ref_types.includes(r.type)) return { err: `${n} must reference ${spec.ref_types.join(" or ")}` };
        void tenant;
        return { v: raw };
      }
    }
  }

  private mask(p: ActionPrincipal, o: OntologyObject | undefined | null): OntologyObject | undefined | null {
    if (!o) return o;
    if ((p.roles ?? []).includes("pii_reader")) return structuredClone(o);
    const pii = new Set((this.actions.schema.objectType(o.type)?.properties ?? []).filter((x) => x.pii).map((x) => x.name));
    const out = structuredClone(o);
    for (const k of Object.keys(out.properties)) if (pii.has(k) && out.properties[k] !== null) out.properties[k] = "[masked]";
    return out;
  }

  /** Builds the plan for a request without mutating anything or writing to the audit log. */
  plan(p: ActionPrincipal, name: string, targetId: string, rawParams: Record<string, unknown> = {}): ActionPlan {
    const def = this.actions.get(name);
    const base = { action: name, action_version: def?.version ?? null, target: def ? `${def.object_type}:${targetId}` : String(targetId), params: {} as Record<string, Scalar>, changes: [] as PlannedChange[], reasons: [] as string[] };
    if (!def) return { ...base, status: "not_found", reasons: [`unknown action ${name}`] };
    if (def.deprecated) return { ...base, status: "invalid", reasons: [`action ${name} is deprecated: ${def.deprecated.reason}`] };
    const roles = new Set(p.roles ?? []);
    const pol = def.policy ?? {};
    // RBAC first: a caller without the role learns nothing about the target.
    if (pol.roles?.length && !pol.roles.some((r) => roles.has(r))) return { ...base, status: "forbidden", reasons: [`requires one of the roles: ${pol.roles.join(", ")}`] };
    for (const a of pol.attributes ?? []) {
      const v = p.attributes?.[a.attribute];
      const ok = a.op === "eq" ? v === a.value : a.op === "ne" ? v !== a.value : Array.isArray(a.value) && a.value.includes(v as Scalar);
      if (!ok) return { ...base, status: "forbidden", reasons: [`attribute ${a.attribute} does not satisfy ${a.op} ${JSON.stringify(a.value)}`] };
    }
    // Row-level: an object the caller may not read does not exist for them.
    const target = this.ontology.get(p, def.object_type, targetId);
    if (!target) return { ...base, status: "not_found", reasons: [`${def.object_type}:${targetId} not found`] };
    if (pol.require_owner && target.owner !== p.subject_id && !(pol.owner_override_roles ?? []).some((r) => roles.has(r))) {
      return { ...base, status: "forbidden", reasons: ["only the owner may run this action"], before: this.mask(p, target)! };
    }
    if (pol.max_classification && classificationRank(target.classification) > classificationRank(pol.max_classification)) {
      return { ...base, status: "forbidden", reasons: [`target is ${target.classification}; this action allows at most ${pol.max_classification}`], before: this.mask(p, target)! };
    }
    // Parameters.
    const problems: string[] = [];
    const params: Record<string, Scalar> = {};
    const declared = new Set(def.params.map((x) => x.name));
    for (const k of Object.keys(rawParams)) if (!declared.has(k)) problems.push(`unknown parameter ${k}`);
    for (const spec of def.params) {
      const r = this.coerce(spec, rawParams[spec.name], p.tenant_id);
      if (r.err) problems.push(r.err);
      else if (r.v !== undefined) params[spec.name] = r.v;
    }
    if (problems.length) return { ...base, params, status: "invalid", reasons: problems, before: this.mask(p, target)! };
    // Pre-conditions.
    const failed = (def.preconditions ?? []).filter((c) => !matches(target, c)).map((c) => `precondition failed: ${c.property} ${c.op} ${JSON.stringify(c.value ?? null)}`);
    if (failed.length) return { ...base, params, status: "precondition_failed", reasons: failed, before: this.mask(p, target)! };
    // Effects.
    const resolve = (s: ValueSource): Scalar | undefined => ("param" in s ? params[s.param] : "value" in s ? s.value : p.subject_id);
    const after = structuredClone(target);
    let links = this.ontology.allLinks(p.tenant_id);
    const changes: PlannedChange[] = [];
    const colRoles = pol.column_roles ?? {};
    const pii = new Set((this.actions.schema.objectType(def.object_type)?.properties ?? []).filter((x) => x.pii).map((x) => x.name));
    let deleted = false;
    for (const e of def.effects) {
      if (e.kind === "set_property") {
        const need = colRoles[e.property] ?? (pii.has(e.property) ? ["pii_writer"] : undefined);
        if (need && !need.some((r) => roles.has(r))) return { ...base, params, status: "forbidden", reasons: [`writing ${e.property} requires one of the roles: ${need.join(", ")}`], before: this.mask(p, target)! };
        const v = resolve(e.from);
        if (v === undefined) continue; // optional parameter not given: leave the column alone
        const before = after.properties[e.property];
        if (before !== v) {
          after.properties[e.property] = v;
          changes.push({ kind: "set_property", property: e.property, before, after: v });
        }
      } else if (e.kind === "add_reader" || e.kind === "remove_reader") {
        const v = resolve(e.from);
        if (typeof v !== "string" || !v) continue;
        const has = after.readers.includes(v);
        if (e.kind === "add_reader" && !has) {
          after.readers = [...after.readers, v];
          changes.push({ kind: "add_reader", subject: v });
        } else if (e.kind === "remove_reader" && has) {
          after.readers = after.readers.filter((x) => x !== v);
          changes.push({ kind: "remove_reader", subject: v });
        }
      } else if (e.kind === "add_link" || e.kind === "remove_link") {
        const other = resolve(e.other);
        if (typeof other !== "string" || !other) continue;
        const self = refOf(target);
        const l: Link = (e.direction ?? "out") === "out" ? { type: e.link_type, from: self, to: other, tenant_id: p.tenant_id } : { type: e.link_type, from: other, to: self, tenant_id: p.tenant_id };
        const same = (x: Link) => x.type === l.type && x.from === l.from && x.to === l.to;
        if (e.kind === "add_link" && !links.some(same)) {
          const lp = this.actions.schema.validateLink(l, links);
          if (lp.length) return { ...base, params, status: "invalid", reasons: lp, before: this.mask(p, target)! };
          links = [...links, l];
          changes.push({ kind: "add_link", link: l });
        } else if (e.kind === "remove_link" && links.some(same)) {
          links = links.filter((x) => !same(x));
          changes.push({ kind: "remove_link", link: l });
        }
      } else {
        deleted = true;
        changes.push({ kind: "delete_object" });
      }
    }
    if (!deleted && changes.length) {
      after.updated_at = this.clock().toISOString();
      const sp = this.actions.schema.validateObject(after);
      if (sp.length) return { ...base, params, status: "invalid", reasons: sp, before: this.mask(p, target)! };
    }
    return { ...base, params, status: "ok", changes, before: this.mask(p, target)!, after: deleted ? null : this.mask(p, changes.length ? after : target)! };
  }

  private record(p: ActionPrincipal, plan: ActionPlan, outcome: AuditOutcome): ActionAuditEntry {
    const def = this.actions.get(plan.action);
    const piiParams = new Set((def?.params ?? []).filter((x) => x.pii).map((x) => x.name));
    const params: Record<string, Scalar> = {};
    for (const [k, v] of Object.entries(plan.params)) params[k] = piiParams.has(k) && v !== null ? `sha256:${sha256(String(v))}` : v;
    const changes = plan.changes.map((c): PlannedChange => {
      if (c.kind === "add_reader" || c.kind === "remove_reader") return { ...c, subject: `sha256:${sha256(c.subject)}` };
      return c;
    });
    return this.audit.append({
      at: this.clock().toISOString(),
      tenant_id: p.tenant_id,
      actor: p.subject_id,
      agent: p.agent ?? "human",
      action: plan.action,
      action_version: plan.action_version,
      target: plan.target,
      outcome,
      params,
      changes,
      reasons: plan.reasons,
    });
  }

  /** Plans the action and records a `dry_run` (or the refusal); commits nothing. */
  dryRun(p: ActionPrincipal, name: string, targetId: string, params: Record<string, unknown> = {}): ActionResult {
    const plan = this.plan(p, name, targetId, params);
    const outcome: AuditOutcome = plan.status === "ok" ? "dry_run" : plan.status === "forbidden" ? "denied" : "rejected";
    return { ...plan, committed: false, audit: this.record(p, plan, outcome) };
  }

  /** Plans, then commits every change or none. */
  apply(p: ActionPrincipal, name: string, targetId: string, params: Record<string, unknown> = {}, opts: { expectedVersion?: number } = {}): ActionResult {
    let plan = this.plan(p, name, targetId, params);
    if (plan.status === "ok" && opts.expectedVersion !== undefined && plan.action_version !== opts.expectedVersion) {
      plan = { ...plan, status: "precondition_failed", changes: [], reasons: [`action ${name} is at version ${plan.action_version}, not ${opts.expectedVersion}`] };
    }
    if (plan.status !== "ok") return { ...plan, committed: false, audit: this.record(p, plan, plan.status === "forbidden" ? "denied" : "rejected") };
    const def = this.actions.get(name)!;
    const ont = this.ontology;
    const current = ont.raw(def.object_type, targetId, p.tenant_id)!;
    try {
      if (plan.changes.some((c) => c.kind === "delete_object")) {
        ont.delete(def.object_type, targetId, p.tenant_id);
      } else if (plan.changes.length) {
        const next = structuredClone(current);
        for (const c of plan.changes) {
          if (c.kind === "set_property") next.properties[c.property] = c.after;
          else if (c.kind === "add_reader") next.readers = [...next.readers, c.subject];
          else if (c.kind === "remove_reader") next.readers = next.readers.filter((x) => x !== c.subject);
        }
        next.updated_at = this.clock().toISOString();
        // Validate first so nothing is half-applied; upsert validates again when a registry is attached.
        this.actions.schema.assertObject(next);
        ont.upsert(next);
        for (const c of plan.changes) {
          if (c.kind === "add_link") ont.link(c.link);
          else if (c.kind === "remove_link") ont.unlink((x) => x.type === c.link.type && x.from === c.link.from && x.to === c.link.to && x.tenant_id === c.link.tenant_id);
        }
      }
    } catch (err) {
      // Roll the object back to its pre-action image (links are only touched after the upsert succeeds).
      ont.upsert(current);
      const reasons = err instanceof OntologySchemaError ? err.problems : [String((err as Error)?.message ?? err)];
      const failed = { ...plan, status: "invalid" as const, reasons };
      return { ...failed, committed: false, audit: this.record(p, failed, "rejected") };
    }
    return { ...plan, committed: true, audit: this.record(p, plan, "applied") };
  }
}

// ---------------------------------------------------------------- the platform's action types

/** Action types for the domain the pipeline actually writes (see defaultRegistry). */
export function defaultActions(schema: OntologyRegistry, opts: { clock?: () => Date } = {}): ActionRegistry {
  const r = new ActionRegistry(schema, opts);
  r.register({
    name: "file.share",
    description: "Share a Cumulus Drive file with another member of the tenant.",
    object_type: "File",
    params: [{ name: "subject_id", kind: "string", required: true, max_length: 128, pii: true, description: "Tenant-scoped pseudonym of the account to share with." }],
    policy: { require_owner: true, max_classification: "confidential" },
    effects: [{ kind: "add_reader", from: { param: "subject_id" } }],
    tags: { product: "cumulus-cloud" },
  });
  r.register({
    name: "file.unshare",
    description: "Stop sharing a Cumulus Drive file with an account.",
    object_type: "File",
    params: [{ name: "subject_id", kind: "string", required: true, max_length: 128, pii: true }],
    policy: { require_owner: true },
    effects: [{ kind: "remove_reader", from: { param: "subject_id" } }],
    tags: { product: "cumulus-cloud" },
  });
  r.register({
    name: "file.move",
    description: "Move a file into another folder.",
    object_type: "File",
    params: [{ name: "folder_id", kind: "string", required: true, nullable: true, max_length: 128 }],
    policy: { require_owner: true },
    effects: [{ kind: "set_property", property: "folder_id", from: { param: "folder_id" } }],
    tags: { product: "cumulus-cloud" },
  });
  r.register({
    name: "file.delete",
    description: "Delete a file object together with its links and search-index entries.",
    object_type: "File",
    params: [],
    policy: { require_owner: true, owner_override_roles: ["tenant_admin"] },
    effects: [{ kind: "delete_object" }],
    tags: { product: "cumulus-cloud" },
  });
  r.register({
    name: "dataset.promote",
    description: "Promote a curated dataset to the serving zone.",
    object_type: "Dataset",
    params: [],
    preconditions: [{ property: "zone", op: "eq", value: "curated" }],
    policy: { roles: ["data_steward"], max_classification: "confidential", column_roles: { zone: ["data_steward"] } },
    effects: [{ kind: "set_property", property: "zone", from: { value: "serving" } }],
  });
  r.register({
    name: "dataset.license",
    description: "Record the licence a dataset was collected under.",
    object_type: "Dataset",
    params: [{ name: "license", kind: "object_ref", required: true, ref_types: ["License"] }],
    policy: { roles: ["data_steward"] },
    effects: [{ kind: "add_link", link_type: "licensed_by", other: { param: "license" } }],
  });
  r.register({
    name: "workflow.retry",
    description: "Queue a failed pipeline run again.",
    object_type: "Workflow",
    params: [],
    preconditions: [{ property: "status", op: "eq", value: "failed" }],
    policy: { roles: ["operator", "tenant_admin"] },
    effects: [{ kind: "set_property", property: "status", from: { value: "pending" } }],
  });
  r.register({
    name: "revenue.adjust",
    description: "Correct the amount of a revenue allocation.",
    object_type: "RevenueAllocation",
    params: [{ name: "amount_minor", kind: "integer", required: true, min: 0 }],
    policy: { roles: ["finance"], attributes: [{ attribute: "mfa", op: "eq", value: true }], column_roles: { amount_minor: ["finance"] } },
    effects: [{ kind: "set_property", property: "amount_minor", from: { param: "amount_minor" } }],
  });
  return r;
}
