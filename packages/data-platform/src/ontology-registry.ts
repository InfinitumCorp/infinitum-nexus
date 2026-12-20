// © Infinitum Corporation®. All rights reserved.
/**
 * Ontology registry (Unity Catalog style): the governed schema for the Infinitum Ontology.
 *
 * - Object Types: a primary key, typed properties, a schema version, tags and deprecation.
 * - Link Types: directed or undirected, with a cardinality and allowed source/target types.
 * - Every registration is validated; a changed definition bumps its version and is recorded
 *   in an append-only schema history. Breaking changes (a property removed, its kind changed,
 *   or an optional property made required) are refused unless explicitly allowed.
 * - Objects and links are validated against the registry on write when an `Ontology` is
 *   constructed with `{ registry }`.
 *
 * The registry serializes to plain JSON (`toJSON` / `OntologyRegistry.fromJSON`) so it can be
 * stored next to the lakehouse tables or in Postgres.
 */
import { LINK_TYPES, OBJECT_TYPES } from "./ontology.ts";
import type { Link, LinkType, ObjectType, OntologyObject } from "./ontology.ts";

export const PROPERTY_KINDS = ["string", "number", "integer", "boolean", "timestamp", "enum"] as const;
export type PropertyKind = (typeof PROPERTY_KINDS)[number];

export interface PropertySpec {
  name: string;
  kind: PropertyKind;
  /** Must be present (and, unless nullable, non-null) on every object. */
  required?: boolean;
  nullable?: boolean;
  /** Allowed values when kind is "enum". */
  values?: string[];
  description?: string;
  /** Marks personal data, so column policies can mask it. */
  pii?: boolean;
}

export interface Deprecation {
  since: string;
  reason: string;
  replaced_by?: string;
}

export interface ObjectTypeSpec {
  name: ObjectType;
  description: string;
  /** "id" (the object id) or a property whose value must equal the object id. */
  primary_key: string;
  properties: PropertySpec[];
  tags?: Record<string, string>;
  /** Reject properties not declared here. Default false: undeclared properties are allowed. */
  strict?: boolean;
}

export interface ObjectTypeDef extends ObjectTypeSpec {
  version: number;
  registered_at: string;
  updated_at: string;
  deprecated?: Deprecation;
}

export const CARDINALITIES = ["one_to_one", "one_to_many", "many_to_one", "many_to_many"] as const;
export type Cardinality = (typeof CARDINALITIES)[number];

export interface LinkTypeSpec {
  name: LinkType;
  description: string;
  from: ObjectType[];
  to: ObjectType[];
  cardinality: Cardinality;
  /** Undirected links are matched in both directions for duplicates. Default true. */
  directed?: boolean;
}

export interface LinkTypeDef extends LinkTypeSpec {
  version: number;
  registered_at: string;
  updated_at: string;
  deprecated?: Deprecation;
}

export interface SchemaChange {
  kind: "object_type" | "link_type";
  name: string;
  from_version: number | null;
  to_version: number;
  breaking: boolean;
  changes: string[];
  at: string;
}

export class OntologySchemaError extends Error {
  readonly problems: string[];
  constructor(message: string, problems: string[]) {
    super(`${message}: ${problems.join("; ")}`);
    this.name = "OntologySchemaError";
    this.problems = problems;
  }
}

const IDENT = /^[a-z][a-z0-9_]{0,62}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function parseRef(ref: string): { type: string; id: string } | null {
  const i = ref.indexOf(":");
  return i > 0 && i < ref.length - 1 ? { type: ref.slice(0, i), id: ref.slice(i + 1) } : null;
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

export interface RegistryOptions {
  clock?: () => Date;
}

export interface RegisterOptions {
  /** Accept a breaking change (it is still recorded as breaking in the history). */
  allowBreaking?: boolean;
}

export interface RegistrySnapshot {
  format: "infinitum.ontology.registry/v1";
  object_types: ObjectTypeDef[];
  link_types: LinkTypeDef[];
  history: SchemaChange[];
}

export class OntologyRegistry {
  private objectDefs = new Map<ObjectType, ObjectTypeDef>();
  private linkDefs = new Map<LinkType, LinkTypeDef>();
  private changes: SchemaChange[] = [];
  private readonly clock: () => Date;

  constructor(opts: RegistryOptions = {}) {
    this.clock = opts.clock ?? (() => new Date());
  }

  private now(): string {
    return this.clock().toISOString();
  }

  // ---- object types ----

  private checkObjectSpec(s: ObjectTypeSpec): string[] {
    const p: string[] = [];
    if (!(OBJECT_TYPES as readonly string[]).includes(s.name)) p.push(`unknown object type ${JSON.stringify(s.name)}`);
    if (typeof s.description !== "string" || !s.description.trim()) p.push("description is required");
    if (!Array.isArray(s.properties)) return [...p, "properties must be an array"];
    const seen = new Set<string>();
    for (const prop of s.properties) {
      const where = `property ${JSON.stringify(prop?.name)}`;
      if (typeof prop?.name !== "string" || !IDENT.test(prop.name)) p.push(`${where}: name must match ${IDENT}`);
      else if (seen.has(prop.name)) p.push(`${where}: declared twice`);
      else seen.add(prop.name);
      if (!(PROPERTY_KINDS as readonly string[]).includes(prop?.kind)) p.push(`${where}: unknown kind ${JSON.stringify(prop?.kind)}`);
      if (prop?.kind === "enum") {
        if (!Array.isArray(prop.values) || !prop.values.length) p.push(`${where}: enum needs values`);
        else if (new Set(prop.values).size !== prop.values.length) p.push(`${where}: enum values repeat`);
      } else if (prop?.values !== undefined) p.push(`${where}: values only apply to enum`);
    }
    if (s.primary_key !== "id") {
      const pk = s.properties.find((x) => x.name === s.primary_key);
      if (!pk) p.push(`primary_key ${JSON.stringify(s.primary_key)} is not a declared property`);
      else if (!pk.required || pk.nullable || (pk.kind !== "string" && pk.kind !== "integer"))
        p.push("primary_key property must be a required, non-nullable string or integer");
    }
    if (s.tags !== undefined) {
      if (!s.tags || typeof s.tags !== "object" || Array.isArray(s.tags)) p.push("tags must be an object");
      else for (const [k, v] of Object.entries(s.tags)) if (!IDENT.test(k) || typeof v !== "string") p.push(`tag ${JSON.stringify(k)} is invalid`);
    }
    return p;
  }

  private diffObject(prev: ObjectTypeDef, next: ObjectTypeSpec): { changes: string[]; breaking: string[] } {
    const changes: string[] = [];
    const breaking: string[] = [];
    const before = new Map(prev.properties.map((x) => [x.name, x]));
    const after = new Map(next.properties.map((x) => [x.name, x]));
    for (const [name, a] of after) {
      const b = before.get(name);
      if (!b) {
        changes.push(`+property ${name}`);
        if (a.required) breaking.push(`new property ${name} is required`);
        continue;
      }
      if (canonical(a) === canonical(b)) continue;
      changes.push(`~property ${name}`);
      if (a.kind !== b.kind) breaking.push(`property ${name} kind ${b.kind} -> ${a.kind}`);
      if (a.required && !b.required) breaking.push(`property ${name} became required`);
      if (b.nullable && !a.nullable) breaking.push(`property ${name} became non-nullable`);
      if (a.kind === "enum" && b.kind === "enum" && (b.values ?? []).some((v) => !(a.values ?? []).includes(v)))
        breaking.push(`property ${name} lost enum values`);
    }
    for (const name of before.keys())
      if (!after.has(name)) {
        changes.push(`-property ${name}`);
        breaking.push(`property ${name} removed`);
      }
    if (prev.primary_key !== next.primary_key) {
      changes.push(`primary_key ${prev.primary_key} -> ${next.primary_key}`);
      breaking.push("primary key changed");
    }
    if (!!prev.strict !== !!next.strict) {
      changes.push(`strict ${!!prev.strict} -> ${!!next.strict}`);
      if (next.strict) breaking.push("type became strict");
    }
    if (prev.description !== next.description) changes.push("description");
    if (canonical(prev.tags ?? {}) !== canonical(next.tags ?? {})) changes.push("tags");
    return { changes, breaking };
  }

  /** Registers or updates an Object Type. Returns the stored definition (unchanged spec = same version). */
  registerObjectType(spec: ObjectTypeSpec, opts: RegisterOptions = {}): ObjectTypeDef {
    const problems = this.checkObjectSpec(spec);
    if (problems.length) throw new OntologySchemaError(`invalid object type ${spec?.name}`, problems);
    const s = clone(spec);
    const prev = this.objectDefs.get(s.name);
    const at = this.now();
    if (!prev) {
      const def: ObjectTypeDef = { ...s, version: 1, registered_at: at, updated_at: at };
      this.objectDefs.set(s.name, def);
      this.changes.push({ kind: "object_type", name: s.name, from_version: null, to_version: 1, breaking: false, changes: ["created"], at });
      return clone(def);
    }
    const { changes, breaking } = this.diffObject(prev, s);
    if (!changes.length) return clone(prev);
    if (breaking.length && !opts.allowBreaking) throw new OntologySchemaError(`breaking change to ${s.name}`, breaking);
    const def: ObjectTypeDef = { ...s, version: prev.version + 1, registered_at: prev.registered_at, updated_at: at, ...(prev.deprecated ? { deprecated: prev.deprecated } : {}) };
    this.objectDefs.set(s.name, def);
    this.changes.push({ kind: "object_type", name: s.name, from_version: prev.version, to_version: def.version, breaking: breaking.length > 0, changes: [...changes, ...breaking.map((b) => `breaking: ${b}`)], at });
    return clone(def);
  }

  deprecateObjectType(name: ObjectType, reason: string, replacedBy?: ObjectType): ObjectTypeDef {
    const prev = this.objectDefs.get(name);
    if (!prev) throw new OntologySchemaError("cannot deprecate", [`object type ${name} is not registered`]);
    if (!reason?.trim()) throw new OntologySchemaError("cannot deprecate", ["reason is required"]);
    if (replacedBy !== undefined && !this.objectDefs.has(replacedBy)) throw new OntologySchemaError("cannot deprecate", [`replacement ${replacedBy} is not registered`]);
    const at = this.now();
    const def: ObjectTypeDef = { ...prev, version: prev.version + 1, updated_at: at, deprecated: { since: at, reason, ...(replacedBy ? { replaced_by: replacedBy } : {}) } };
    this.objectDefs.set(name, def);
    this.changes.push({ kind: "object_type", name, from_version: prev.version, to_version: def.version, breaking: false, changes: [`deprecated: ${reason}`], at });
    return clone(def);
  }

  objectType(name: ObjectType): ObjectTypeDef | undefined {
    const d = this.objectDefs.get(name);
    return d && clone(d);
  }

  objectTypes(): ObjectTypeDef[] {
    return [...this.objectDefs.values()].map(clone);
  }

  // ---- link types ----

  private checkLinkSpec(s: LinkTypeSpec): string[] {
    const p: string[] = [];
    if (!(LINK_TYPES as readonly string[]).includes(s.name)) p.push(`unknown link type ${JSON.stringify(s.name)}`);
    if (typeof s.description !== "string" || !s.description.trim()) p.push("description is required");
    if (!(CARDINALITIES as readonly string[]).includes(s.cardinality)) p.push(`unknown cardinality ${JSON.stringify(s.cardinality)}`);
    for (const side of ["from", "to"] as const) {
      const list = s[side];
      if (!Array.isArray(list) || !list.length) p.push(`${side} must list at least one object type`);
      else
        for (const t of list) {
          if (!this.objectDefs.has(t)) p.push(`${side} type ${JSON.stringify(t)} is not a registered object type`);
        }
    }
    if (s.directed === false && canonical([...(s.from ?? [])].sort()) !== canonical([...(s.to ?? [])].sort()))
      p.push("an undirected link type must allow the same types on both ends");
    if (s.directed === false && (s.cardinality === "one_to_many" || s.cardinality === "many_to_one"))
      p.push("an undirected link type cannot have an asymmetric cardinality");
    return p;
  }

  registerLinkType(spec: LinkTypeSpec, opts: RegisterOptions = {}): LinkTypeDef {
    const problems = this.checkLinkSpec(spec);
    if (problems.length) throw new OntologySchemaError(`invalid link type ${spec?.name}`, problems);
    const s = clone(spec);
    const prev = this.linkDefs.get(s.name);
    const at = this.now();
    if (!prev) {
      const def: LinkTypeDef = { ...s, version: 1, registered_at: at, updated_at: at };
      this.linkDefs.set(s.name, def);
      this.changes.push({ kind: "link_type", name: s.name, from_version: null, to_version: 1, breaking: false, changes: ["created"], at });
      return clone(def);
    }
    const changes: string[] = [];
    const breaking: string[] = [];
    for (const side of ["from", "to"] as const) {
      const removed = prev[side].filter((t) => !s[side].includes(t));
      const added = s[side].filter((t) => !prev[side].includes(t));
      if (added.length) changes.push(`+${side} ${added.join(",")}`);
      if (removed.length) {
        changes.push(`-${side} ${removed.join(",")}`);
        breaking.push(`${side} no longer allows ${removed.join(",")}`);
      }
    }
    if (prev.cardinality !== s.cardinality) {
      changes.push(`cardinality ${prev.cardinality} -> ${s.cardinality}`);
      const many = (c: Cardinality, end: "from" | "to") => c === "many_to_many" || (end === "from" ? c === "one_to_many" : c === "many_to_one");
      // Tightening either end (many -> one) can invalidate stored links.
      if ((many(prev.cardinality, "from") && !many(s.cardinality, "from")) || (many(prev.cardinality, "to") && !many(s.cardinality, "to")))
        breaking.push("cardinality tightened");
    }
    if ((prev.directed ?? true) !== (s.directed ?? true)) {
      changes.push(`directed ${prev.directed ?? true} -> ${s.directed ?? true}`);
      breaking.push("directionality changed");
    }
    if (prev.description !== s.description) changes.push("description");
    if (!changes.length) return clone(prev);
    if (breaking.length && !opts.allowBreaking) throw new OntologySchemaError(`breaking change to ${s.name}`, breaking);
    const def: LinkTypeDef = { ...s, version: prev.version + 1, registered_at: prev.registered_at, updated_at: at, ...(prev.deprecated ? { deprecated: prev.deprecated } : {}) };
    this.linkDefs.set(s.name, def);
    this.changes.push({ kind: "link_type", name: s.name, from_version: prev.version, to_version: def.version, breaking: breaking.length > 0, changes: [...changes, ...breaking.map((b) => `breaking: ${b}`)], at });
    return clone(def);
  }

  linkType(name: LinkType): LinkTypeDef | undefined {
    const d = this.linkDefs.get(name);
    return d && clone(d);
  }

  linkTypes(): LinkTypeDef[] {
    return [...this.linkDefs.values()].map(clone);
  }

  /** Append-only record of every schema registration and version bump. */
  history(): SchemaChange[] {
    return this.changes.map(clone);
  }

  // ---- write validation ----

  validateObject(o: OntologyObject): string[] {
    const def = this.objectDefs.get(o.type);
    if (!def) return [`object type ${o.type} is not registered`];
    const p: string[] = [];
    if (def.deprecated) p.push(`object type ${o.type} is deprecated: ${def.deprecated.reason}`);
    if (typeof o.id !== "string" || !o.id) p.push("id is required");
    if (typeof o.tenant_id !== "string" || !o.tenant_id) p.push("tenant_id is required");
    if (typeof o.updated_at !== "string" || !ISO.test(o.updated_at) || Number.isNaN(Date.parse(o.updated_at))) p.push("updated_at must be an ISO-8601 timestamp");
    const props = o.properties ?? {};
    const declared = new Map(def.properties.map((x) => [x.name, x]));
    for (const spec of def.properties) {
      const has = Object.hasOwn(props, spec.name);
      const v = has ? props[spec.name] : undefined;
      if (!has || v === undefined) {
        if (spec.required) p.push(`${spec.name} is required`);
        continue;
      }
      if (v === null) {
        if (!spec.nullable) p.push(`${spec.name} must not be null`);
        continue;
      }
      switch (spec.kind) {
        case "string":
          if (typeof v !== "string") p.push(`${spec.name} must be a string`);
          break;
        case "number":
          if (typeof v !== "number" || !Number.isFinite(v)) p.push(`${spec.name} must be a finite number`);
          break;
        case "integer":
          if (typeof v !== "number" || !Number.isSafeInteger(v)) p.push(`${spec.name} must be an integer`);
          break;
        case "boolean":
          if (typeof v !== "boolean") p.push(`${spec.name} must be a boolean`);
          break;
        case "timestamp":
          if (typeof v !== "string" || !ISO.test(v) || Number.isNaN(Date.parse(v))) p.push(`${spec.name} must be an ISO-8601 timestamp`);
          break;
        case "enum":
          if (typeof v !== "string" || !(spec.values ?? []).includes(v)) p.push(`${spec.name} must be one of ${(spec.values ?? []).join(", ")}`);
          break;
      }
    }
    if (def.strict) for (const k of Object.keys(props)) if (!declared.has(k)) p.push(`${k} is not a declared property of ${o.type}`);
    if (def.primary_key !== "id" && props[def.primary_key] !== undefined && String(props[def.primary_key]) !== o.id)
      p.push(`primary key ${def.primary_key} must equal id`);
    return p;
  }

  assertObject(o: OntologyObject): void {
    const p = this.validateObject(o);
    if (p.length) throw new OntologySchemaError(`invalid ${o?.type} ${o?.id}`, p);
  }

  /** Validates a new link against its type and the links already stored (for cardinality). */
  validateLink(l: Link, existing: readonly Link[]): string[] {
    const def = this.linkDefs.get(l.type);
    if (!def) return [`link type ${l.type} is not registered`];
    const p: string[] = [];
    if (def.deprecated) p.push(`link type ${l.type} is deprecated: ${def.deprecated.reason}`);
    const from = parseRef(l.from);
    const to = parseRef(l.to);
    if (!from) p.push(`from ${JSON.stringify(l.from)} must be "Type:id"`);
    else if (!(def.from as string[]).includes(from.type)) p.push(`${l.type} cannot start at ${from.type} (allowed: ${def.from.join(", ")})`);
    if (!to) p.push(`to ${JSON.stringify(l.to)} must be "Type:id"`);
    else if (!(def.to as string[]).includes(to.type)) p.push(`${l.type} cannot end at ${to.type} (allowed: ${def.to.join(", ")})`);
    if (p.length) return p;
    const directed = def.directed ?? true;
    const same = existing.filter((x) => x.type === l.type && x.tenant_id === l.tenant_id);
    const isDup = (x: Link) => (x.from === l.from && x.to === l.to) || (!directed && x.from === l.to && x.to === l.from);
    const others = same.filter((x) => !isDup(x));
    const touches = (x: Link, ref: string) => x.from === ref || (!directed && x.to === ref);
    const touchedBy = (x: Link, ref: string) => x.to === ref || (!directed && x.from === ref);
    // "one" on the target side: a source has at most one outgoing link of this type.
    if ((def.cardinality === "many_to_one" || def.cardinality === "one_to_one") && others.some((x) => touches(x, l.from)))
      p.push(`${l.from} already has a ${l.type} link (cardinality ${def.cardinality})`);
    // "one" on the source side: a target has at most one incoming link of this type.
    if ((def.cardinality === "one_to_many" || def.cardinality === "one_to_one") && others.some((x) => touchedBy(x, l.to)))
      p.push(`${l.to} already has an incoming ${l.type} link (cardinality ${def.cardinality})`);
    return p;
  }

  assertLink(l: Link, existing: readonly Link[]): void {
    const p = this.validateLink(l, existing);
    if (p.length) throw new OntologySchemaError(`invalid link ${l?.type} ${l?.from} -> ${l?.to}`, p);
  }

  // ---- persistence ----

  toJSON(): RegistrySnapshot {
    return { format: "infinitum.ontology.registry/v1", object_types: this.objectTypes(), link_types: this.linkTypes(), history: this.history() };
  }

  /** Rebuilds a registry from a snapshot, re-validating every definition. */
  static fromJSON(snap: RegistrySnapshot, opts: RegistryOptions = {}): OntologyRegistry {
    if (snap?.format !== "infinitum.ontology.registry/v1") throw new OntologySchemaError("cannot load registry", [`unknown format ${JSON.stringify(snap?.format)}`]);
    const r = new OntologyRegistry(opts);
    for (const d of snap.object_types ?? []) {
      const { version, registered_at, updated_at, deprecated, ...spec } = d;
      const p = r.checkObjectSpec(spec);
      if (p.length) throw new OntologySchemaError(`invalid stored object type ${d.name}`, p);
      if (!Number.isSafeInteger(version) || version < 1) throw new OntologySchemaError(`invalid stored object type ${d.name}`, ["version must be a positive integer"]);
      r.objectDefs.set(d.name, clone({ ...spec, version, registered_at, updated_at, ...(deprecated ? { deprecated } : {}) }));
    }
    for (const d of snap.link_types ?? []) {
      const { version, registered_at, updated_at, deprecated, ...spec } = d;
      const p = r.checkLinkSpec(spec);
      if (p.length) throw new OntologySchemaError(`invalid stored link type ${d.name}`, p);
      if (!Number.isSafeInteger(version) || version < 1) throw new OntologySchemaError(`invalid stored link type ${d.name}`, ["version must be a positive integer"]);
      r.linkDefs.set(d.name, clone({ ...spec, version, registered_at, updated_at, ...(deprecated ? { deprecated } : {}) }));
    }
    r.changes = (snap.history ?? []).map(clone);
    return r;
  }
}

const CLASSIFIED = { domain: "cumulus" } as const;

/**
 * The Infinitum Ontology's own domain, matching what the pipeline writes today
 * (Accounts own Files; Files are shared with Accounts) plus the catalogue types.
 */
export function defaultRegistry(opts: RegistryOptions = {}): OntologyRegistry {
  const r = new OntologyRegistry(opts);
  const t = (name: ObjectType, description: string, properties: PropertySpec[] = [], tags: Record<string, string> = {}) =>
    r.registerObjectType({ name, description, primary_key: "id", properties, tags: { ...CLASSIFIED, ...tags } });
  t("Account", "A Cumulus ID subject, identified by a tenant-scoped pseudonym.", [], { pii: "pseudonymous" });
  t("Organization", "A tenant organisation that groups accounts.", [{ name: "name", kind: "string" }]);
  t("Product", "An Infinitum product that produces or consumes data.", [{ name: "name", kind: "string" }]);
  t("File", "A stored file in Cumulus Drive.", [
    { name: "size_bytes", kind: "integer", nullable: true, description: "Size of the current version in bytes." },
    { name: "media_type", kind: "string", nullable: true },
    { name: "version", kind: "integer", nullable: true, description: "Current version number, starting at 1." },
    { name: "folder_id", kind: "string", nullable: true },
  ]);
  t("Dataset", "A curated lakehouse table.", [
    { name: "zone", kind: "enum", values: ["raw", "curated", "serving"] },
    { name: "row_count", kind: "integer", nullable: true },
  ]);
  t("Event", "A single collected event.", [{ name: "event_type", kind: "string" }, { name: "occurred_at", kind: "timestamp" }]);
  t("Workflow", "A pipeline or automation run.", [{ name: "status", kind: "enum", values: ["pending", "running", "succeeded", "failed"] }]);
  t("Device", "A device registered to an account.", [{ name: "platform", kind: "string" }]);
  t("Source", "An upstream system that sends events.", [{ name: "product", kind: "string" }]);
  t("Permission", "A grant of access to an object.", [{ name: "scope", kind: "string" }]);
  t("License", "The licence terms data was collected under.", [{ name: "terms", kind: "string" }]);
  t("RevenueAllocation", "A share of revenue attributed to a data contribution.", [
    { name: "amount_minor", kind: "integer", description: "Amount in minor currency units." },
    { name: "currency", kind: "string" },
  ]);
  r.registerLinkType({ name: "owns", description: "An account owns an object; every file has exactly one owner.", from: ["Account", "Organization"], to: ["File", "Dataset", "Device", "Workflow"], cardinality: "one_to_many" });
  r.registerLinkType({ name: "shared_with", description: "An object is shared with an account.", from: ["File", "Dataset"], to: ["Account"], cardinality: "many_to_many" });
  r.registerLinkType({ name: "member_of", description: "An account belongs to organisations.", from: ["Account"], to: ["Organization"], cardinality: "many_to_many" });
  r.registerLinkType({ name: "derived_from", description: "Lineage: an object was built from another.", from: ["Dataset", "File", "Event"], to: ["Dataset", "File", "Event", "Source"], cardinality: "many_to_many" });
  r.registerLinkType({ name: "licensed_by", description: "Data was collected under a licence.", from: ["Dataset", "File", "Event"], to: ["License"], cardinality: "many_to_one" });
  r.registerLinkType({ name: "produced_by", description: "An object was produced by a product or workflow.", from: ["Dataset", "Event", "RevenueAllocation"], to: ["Product", "Workflow", "Source"], cardinality: "many_to_one" });
  return r;
}
