// © Infinitum Corporation®. All rights reserved.
/**
 * Governed metrics and derived attributes for the Infinitum Ontology (Databricks Unity
 * Ontology / metric-view style): every KPI has exactly one canonical, declarative
 * computation, so agents and dashboards never re-derive a number their own way.
 *
 * - Derived attributes: a named per-object value computed from an object's properties with
 *   a small arithmetic expression (`File.size_mib = size_bytes / 1048576`).
 * - Aggregate metrics: count, count_distinct, sum, avg, min or max over an Object Type,
 *   optionally restricted by declarative filters.
 * - Ratio metrics: one governed metric divided by another (both over the same group-by).
 *
 * Definitions are validated against the `OntologyRegistry` (the type must exist, the
 * property must be declared and numeric where the aggregation needs it). A changed
 * definition bumps its version and is recorded in an append-only history. Computation reads
 * only the objects the viewer may read, so a metric never leaks rows a search would hide.
 */
import type { ObjectType, Ontology, OntologyObject, Viewer } from "./ontology.ts";
import { OntologySchemaError, type OntologyRegistry, type PropertyKind } from "./ontology-registry.ts";

export const AGGREGATIONS = ["count", "count_distinct", "sum", "avg", "min", "max"] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];

export const FILTER_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "is_null", "not_null"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

type Scalar = string | number | boolean | null;

export interface Filter {
  property: string;
  op: FilterOp;
  value?: Scalar | Scalar[];
}

/** Arithmetic over properties: a property name, a numeric literal, or an operation. */
export type Expr = { prop: string } | { lit: number } | { op: "add" | "sub" | "mul" | "div"; args: [Expr, Expr] };

export interface DerivedAttributeSpec {
  object_type: ObjectType;
  name: string;
  description: string;
  expr: Expr;
  unit?: string;
}

export interface DerivedAttributeDef extends DerivedAttributeSpec {
  version: number;
  registered_at: string;
  updated_at: string;
}

interface MetricBase {
  name: string;
  description: string;
  unit?: string;
  owner?: string;
  tags?: Record<string, string>;
}

export interface AggregateMetricSpec extends MetricBase {
  kind: "aggregate";
  object_type: ObjectType;
  aggregation: Aggregation;
  /** Property or derived attribute aggregated over; not used by "count". */
  property?: string;
  filters?: Filter[];
}

export interface RatioMetricSpec extends MetricBase {
  kind: "ratio";
  numerator: string;
  denominator: string;
}

export type MetricSpec = AggregateMetricSpec | RatioMetricSpec;
export type MetricDef = MetricSpec & { version: number; registered_at: string; updated_at: string };

export interface MetricChange {
  kind: "metric" | "derived_attribute";
  name: string;
  from_version: number | null;
  to_version: number;
  at: string;
}

export interface MetricRow {
  /** Group-by property values (empty object when not grouped). */
  group: Record<string, Scalar>;
  value: number | null;
  /** Objects that contributed (for ratios, the denominator's count). */
  count: number;
}

export interface MetricResult {
  metric: string;
  version: number;
  unit?: string;
  group_by: string[];
  rows: MetricRow[];
}

export interface ComputeOptions {
  group_by?: string[];
  /** Extra filters applied on top of the metric's own (they can only narrow it). */
  where?: Filter[];
}

export interface MetricSnapshot {
  format: "infinitum.ontology.metrics/v1";
  derived: DerivedAttributeDef[];
  metrics: MetricDef[];
  history: MetricChange[];
}

const IDENT = /^[a-z][a-z0-9_]{0,62}$/;
const NUMERIC: readonly PropertyKind[] = ["number", "integer"];
const ORDERED: readonly PropertyKind[] = ["number", "integer", "timestamp", "string"];
const MAX_EXPR_DEPTH = 16;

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

function exprProps(e: Expr, out: string[] = [], depth = 0): string[] {
  if (depth > MAX_EXPR_DEPTH) throw new OntologySchemaError("invalid expression", [`nested deeper than ${MAX_EXPR_DEPTH}`]);
  if ("prop" in e) out.push(e.prop);
  else if ("op" in e) for (const a of e.args) exprProps(a, out, depth + 1);
  return out;
}

function evalExpr(e: Expr, props: OntologyObject["properties"]): number | null {
  if ("lit" in e) return e.lit;
  if ("prop" in e) {
    const v = props[e.prop];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  const a = evalExpr(e.args[0], props);
  const b = evalExpr(e.args[1], props);
  if (a === null || b === null) return null;
  switch (e.op) {
    case "add":
      return a + b;
    case "sub":
      return a - b;
    case "mul":
      return a * b;
    case "div":
      return b === 0 ? null : a / b;
  }
}

function cmp(a: Scalar, b: Scalar): number | null {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

function matches(v: Scalar | undefined, f: Filter): boolean {
  const x = v === undefined ? null : v;
  switch (f.op) {
    case "is_null":
      return x === null;
    case "not_null":
      return x !== null;
    case "eq":
      return x === f.value;
    case "ne":
      return x !== f.value;
    case "in":
      return Array.isArray(f.value) && f.value.includes(x);
    default: {
      if (x === null) return false;
      const c = cmp(x, f.value as Scalar);
      if (c === null) return false;
      return f.op === "gt" ? c > 0 : f.op === "gte" ? c >= 0 : f.op === "lt" ? c < 0 : c <= 0;
    }
  }
}

export interface MetricRegistryOptions {
  clock?: () => Date;
}

export class MetricRegistry {
  private derivedDefs = new Map<string, DerivedAttributeDef>();
  private metricDefs = new Map<string, MetricDef>();
  private changes: MetricChange[] = [];
  private readonly clock: () => Date;
  readonly schema: OntologyRegistry;

  constructor(schema: OntologyRegistry, opts: MetricRegistryOptions = {}) {
    this.schema = schema;
    this.clock = opts.clock ?? (() => new Date());
  }

  private now(): string {
    return this.clock().toISOString();
  }

  private derivedKey(type: string, name: string): string {
    return `${type}.${name}`;
  }

  /** Kind of a declared property or derived attribute on a type, or undefined. */
  private fieldKind(type: ObjectType, name: string): PropertyKind | undefined {
    if (name === "id") return "string";
    const def = this.schema.objectType(type);
    const p = def?.properties.find((x) => x.name === name);
    if (p) return p.kind;
    return this.derivedDefs.has(this.derivedKey(type, name)) ? "number" : undefined;
  }

  private checkFilters(type: ObjectType, filters: Filter[] | undefined, p: string[]): void {
    if (filters === undefined) return;
    if (!Array.isArray(filters)) {
      p.push("filters must be an array");
      return;
    }
    for (const f of filters) {
      const where = `filter on ${JSON.stringify(f?.property)}`;
      const kind = typeof f?.property === "string" ? this.fieldKind(type, f.property) : undefined;
      if (!kind) p.push(`${where}: not a declared property of ${type}`);
      if (!(FILTER_OPS as readonly string[]).includes(f?.op)) p.push(`${where}: unknown op ${JSON.stringify(f?.op)}`);
      else if (f.op === "in" && !Array.isArray(f.value)) p.push(`${where}: "in" needs an array value`);
      else if ((f.op === "is_null" || f.op === "not_null") && f.value !== undefined) p.push(`${where}: ${f.op} takes no value`);
      else if (f.op !== "in" && f.op !== "is_null" && f.op !== "not_null" && (f.value === undefined || Array.isArray(f.value)))
        p.push(`${where}: ${f.op} needs a single value`);
      else if (kind && ["gt", "gte", "lt", "lte"].includes(f.op) && !ORDERED.includes(kind)) p.push(`${where}: ${kind} is not ordered`);
    }
  }

  private record(kind: MetricChange["kind"], name: string, from: number | null, to: number, at: string): void {
    this.changes.push({ kind, name, from_version: from, to_version: to, at });
  }

  // ---- derived attributes ----

  private checkDerived(s: DerivedAttributeSpec): string[] {
    const p: string[] = [];
    const def = this.schema.objectType(s?.object_type);
    if (!def) p.push(`object type ${JSON.stringify(s?.object_type)} is not registered`);
    if (typeof s?.name !== "string" || !IDENT.test(s.name)) p.push(`name must match ${IDENT}`);
    else if (def?.properties.some((x) => x.name === s.name)) p.push(`${s.name} clashes with a declared property`);
    if (typeof s?.description !== "string" || !s.description.trim()) p.push("description is required");
    let props: string[] = [];
    try {
      props = exprProps(s?.expr);
    } catch (e) {
      p.push(...(e instanceof OntologySchemaError ? e.problems : ["invalid expression"]));
    }
    const shape = (e: Expr, d = 0): boolean =>
      d <= MAX_EXPR_DEPTH &&
      !!e &&
      typeof e === "object" &&
      (("lit" in e && typeof e.lit === "number" && Number.isFinite(e.lit)) ||
        ("prop" in e && typeof e.prop === "string") ||
        ("op" in e && ["add", "sub", "mul", "div"].includes(e.op) && Array.isArray(e.args) && e.args.length === 2 && e.args.every((a) => shape(a, d + 1))));
    if (!shape(s?.expr)) p.push("expr must be {prop}, {lit: finite number} or {op: add|sub|mul|div, args: [expr, expr]}");
    else if (def)
      for (const name of props) {
        const pr = def.properties.find((x) => x.name === name);
        if (!pr) p.push(`expr uses undeclared property ${JSON.stringify(name)}`);
        else if (!NUMERIC.includes(pr.kind)) p.push(`expr property ${name} is ${pr.kind}, not numeric`);
      }
    return p;
  }

  defineDerived(spec: DerivedAttributeSpec): DerivedAttributeDef {
    const p = this.checkDerived(spec);
    if (p.length) throw new OntologySchemaError(`invalid derived attribute ${spec?.object_type}.${spec?.name}`, p);
    const key = this.derivedKey(spec.object_type, spec.name);
    const prev = this.derivedDefs.get(key);
    const at = this.now();
    const s = structuredClone(spec);
    if (prev) {
      const { version, registered_at, updated_at, ...old } = prev;
      if (canonical(old) === canonical(s)) return structuredClone(prev);
      const next: DerivedAttributeDef = { ...s, version: version + 1, registered_at, updated_at: at };
      this.derivedDefs.set(key, next);
      this.record("derived_attribute", key, version, next.version, at);
      return structuredClone(next);
    }
    const def: DerivedAttributeDef = { ...s, version: 1, registered_at: at, updated_at: at };
    this.derivedDefs.set(key, def);
    this.record("derived_attribute", key, null, 1, at);
    return structuredClone(def);
  }

  derived(type: ObjectType, name: string): DerivedAttributeDef | undefined {
    const d = this.derivedDefs.get(this.derivedKey(type, name));
    return d && structuredClone(d);
  }

  /** Value of a property or derived attribute on one object. */
  valueOf(o: OntologyObject, field: string): Scalar {
    if (field === "id") return o.id;
    const d = this.derivedDefs.get(this.derivedKey(o.type, field));
    if (d) return evalExpr(d.expr, o.properties);
    const v = o.properties[field];
    return v === undefined ? null : v;
  }

  // ---- metrics ----

  private checkMetric(s: MetricSpec): string[] {
    const p: string[] = [];
    if (typeof s?.name !== "string" || !IDENT.test(s.name)) p.push(`name must match ${IDENT}`);
    if (typeof s?.description !== "string" || !s.description.trim()) p.push("description is required");
    if (s?.tags !== undefined && (typeof s.tags !== "object" || !s.tags || Object.values(s.tags).some((v) => typeof v !== "string")))
      p.push("tags must map names to strings");
    if (s?.kind === "aggregate") {
      if (!this.schema.objectType(s.object_type)) p.push(`object type ${JSON.stringify(s.object_type)} is not registered`);
      else {
        if (!(AGGREGATIONS as readonly string[]).includes(s.aggregation)) p.push(`unknown aggregation ${JSON.stringify(s.aggregation)}`);
        else if (s.aggregation === "count") {
          if (s.property !== undefined) p.push("count takes no property");
        } else {
          const kind = s.property === undefined ? undefined : this.fieldKind(s.object_type, s.property);
          if (!kind) p.push(`${s.aggregation} needs a declared property of ${s.object_type}`);
          else if (["sum", "avg", "min", "max"].includes(s.aggregation) && !NUMERIC.includes(kind))
            p.push(`${s.aggregation} needs a numeric property; ${s.property} is ${kind}`);
        }
        this.checkFilters(s.object_type, s.filters, p);
      }
    } else if (s?.kind === "ratio") {
      for (const side of ["numerator", "denominator"] as const) {
        const ref = this.metricDefs.get(s[side]);
        if (!ref) p.push(`${side} ${JSON.stringify(s[side])} is not a registered metric`);
        else if (ref.kind !== "aggregate") p.push(`${side} ${s[side]} must be an aggregate metric`);
      }
      if (s.numerator === s.denominator) p.push("numerator and denominator must differ");
    } else p.push(`kind must be "aggregate" or "ratio"`);
    return p;
  }

  /** Registers or updates a governed metric. Unchanged spec = same version. */
  define(spec: MetricSpec): MetricDef {
    const p = this.checkMetric(spec);
    if (p.length) throw new OntologySchemaError(`invalid metric ${spec?.name}`, p);
    const prev = this.metricDefs.get(spec.name);
    if (prev && prev.kind === "aggregate" && spec.kind !== "aggregate") {
      const dependents = [...this.metricDefs.values()].filter((m) => m.kind === "ratio" && (m.numerator === spec.name || m.denominator === spec.name));
      if (dependents.length) throw new OntologySchemaError(`invalid metric ${spec.name}`, [`ratio metrics ${dependents.map((m) => m.name).join(", ")} depend on it as an aggregate`]);
    }
    const at = this.now();
    const s = structuredClone(spec);
    if (prev) {
      const { version, registered_at, updated_at, ...old } = prev;
      if (canonical(old) === canonical(s)) return structuredClone(prev);
      const next = { ...s, version: version + 1, registered_at, updated_at: at } as MetricDef;
      this.metricDefs.set(s.name, next);
      this.record("metric", s.name, version, next.version, at);
      return structuredClone(next);
    }
    const def = { ...s, version: 1, registered_at: at, updated_at: at } as MetricDef;
    this.metricDefs.set(s.name, def);
    this.record("metric", s.name, null, 1, at);
    return structuredClone(def);
  }

  metric(name: string): MetricDef | undefined {
    const m = this.metricDefs.get(name);
    return m && structuredClone(m);
  }

  metrics(): MetricDef[] {
    return [...this.metricDefs.values()].sort((a, b) => a.name.localeCompare(b.name)).map((m) => structuredClone(m));
  }

  history(): MetricChange[] {
    return this.changes.map((c) => ({ ...c }));
  }

  /** Computes a governed metric over the objects the viewer may read. */
  compute(ontology: Ontology, viewer: Viewer, name: string, opts: ComputeOptions = {}): MetricResult {
    const m = this.metricDefs.get(name);
    if (!m) throw new OntologySchemaError("cannot compute metric", [`unknown metric ${JSON.stringify(name)}`]);
    const groupBy = opts.group_by ?? [];
    if (m.kind === "ratio") {
      const num = this.compute(ontology, viewer, m.numerator, opts);
      const den = this.compute(ontology, viewer, m.denominator, opts);
      const numByKey = new Map(num.rows.map((r) => [canonical(r.group), r]));
      const rows: MetricRow[] = den.rows.map((d) => {
        const n = numByKey.get(canonical(d.group));
        const nv = n?.value ?? (n ? null : 0);
        return { group: d.group, value: d.value === null || d.value === 0 || nv === null ? null : nv / d.value, count: d.count };
      });
      return { metric: m.name, version: m.version, ...(m.unit ? { unit: m.unit } : {}), group_by: groupBy, rows };
    }
    const p: string[] = [];
    for (const g of groupBy) if (!this.fieldKind(m.object_type, g)) p.push(`group_by ${JSON.stringify(g)} is not a declared property of ${m.object_type}`);
    this.checkFilters(m.object_type, opts.where, p);
    if (p.length) throw new OntologySchemaError(`cannot compute metric ${name}`, p);
    const filters = [...(m.filters ?? []), ...(opts.where ?? [])];
    const groups = new Map<string, { group: Record<string, Scalar>; values: Scalar[]; count: number }>();
    for (const o of ontology.all(viewer.tenant_id, m.object_type)) {
      if (!ontology.canRead(viewer, o)) continue;
      if (!filters.every((f) => matches(this.valueOf(o, f.property), f))) continue;
      const group: Record<string, Scalar> = {};
      for (const g of groupBy) group[g] = this.valueOf(o, g);
      const key = canonical(group);
      let acc = groups.get(key);
      if (!acc) groups.set(key, (acc = { group, values: [], count: 0 }));
      acc.count++;
      if (m.property !== undefined) acc.values.push(this.valueOf(o, m.property));
    }
    if (!groupBy.length && !groups.size) groups.set("{}", { group: {}, values: [], count: 0 });
    const rows: MetricRow[] = [...groups.values()].map((g) => ({ group: g.group, value: aggregate(m.aggregation, g.values, g.count), count: g.count }));
    rows.sort((a, b) => canonical(a.group).localeCompare(canonical(b.group)));
    return { metric: m.name, version: m.version, ...(m.unit ? { unit: m.unit } : {}), group_by: groupBy, rows };
  }

  // ---- persistence ----

  toJSON(): MetricSnapshot {
    return {
      format: "infinitum.ontology.metrics/v1",
      derived: [...this.derivedDefs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, d]) => structuredClone(d)),
      metrics: this.metrics(),
      history: this.history(),
    };
  }

  /** Rebuilds from a snapshot, re-validating every definition against `schema`. */
  static fromJSON(snap: MetricSnapshot, schema: OntologyRegistry, opts: MetricRegistryOptions = {}): MetricRegistry {
    if (snap?.format !== "infinitum.ontology.metrics/v1") throw new OntologySchemaError("cannot load metrics", [`unknown format ${JSON.stringify(snap?.format)}`]);
    const r = new MetricRegistry(schema, opts);
    const okVersion = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 1;
    for (const d of snap.derived ?? []) {
      const { version, registered_at, updated_at, ...spec } = d;
      const p = r.checkDerived(spec);
      if (!okVersion(version)) p.push("version must be a positive integer");
      if (p.length) throw new OntologySchemaError(`invalid stored derived attribute ${d.object_type}.${d.name}`, p);
      r.derivedDefs.set(r.derivedKey(d.object_type, d.name), structuredClone(d));
    }
    // Aggregates first so ratios can resolve their inputs.
    const ordered = [...(snap.metrics ?? [])].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "aggregate" ? -1 : 1));
    for (const d of ordered) {
      const { version, registered_at, updated_at, ...spec } = d;
      const p = r.checkMetric(spec as MetricSpec);
      if (!okVersion(version)) p.push("version must be a positive integer");
      if (p.length) throw new OntologySchemaError(`invalid stored metric ${d.name}`, p);
      r.metricDefs.set(d.name, structuredClone(d));
    }
    r.changes = (snap.history ?? []).map((c) => ({ ...c }));
    return r;
  }
}

function aggregate(a: Aggregation, values: Scalar[], count: number): number | null {
  if (a === "count") return count;
  if (a === "count_distinct") return new Set(values.filter((v) => v !== null).map((v) => canonical(v))).size;
  const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!nums.length) return a === "sum" ? 0 : null;
  switch (a) {
    case "sum":
      return nums.reduce((s, x) => s + x, 0);
    case "avg":
      return nums.reduce((s, x) => s + x, 0) / nums.length;
    case "min":
      return Math.min(...nums);
    case "max":
      return Math.max(...nums);
  }
}

/** The Infinitum Ontology's governed KPIs, over the types `defaultRegistry()` declares. */
export function defaultMetrics(schema: OntologyRegistry, opts: MetricRegistryOptions = {}): MetricRegistry {
  const r = new MetricRegistry(schema, opts);
  r.defineDerived({
    object_type: "File",
    name: "size_mib",
    description: "File size in mebibytes.",
    expr: { op: "div", args: [{ prop: "size_bytes" }, { lit: 1048576 }] },
    unit: "MiB",
  });
  r.define({ kind: "aggregate", name: "file_count", description: "Number of stored files.", object_type: "File", aggregation: "count", unit: "files" });
  r.define({ kind: "aggregate", name: "storage_bytes", description: "Bytes stored across current file versions.", object_type: "File", aggregation: "sum", property: "size_bytes", unit: "bytes" });
  r.define({ kind: "ratio", name: "avg_file_size_bytes", description: "Mean stored file size.", numerator: "storage_bytes", denominator: "file_count", unit: "bytes" });
  r.define({ kind: "aggregate", name: "dataset_rows", description: "Rows across curated and serving datasets.", object_type: "Dataset", aggregation: "sum", property: "row_count", filters: [{ property: "zone", op: "in", value: ["curated", "serving"] }], unit: "rows" });
  r.define({ kind: "aggregate", name: "workflow_runs", description: "Finished workflow runs.", object_type: "Workflow", aggregation: "count", filters: [{ property: "status", op: "in", value: ["succeeded", "failed"] }], unit: "runs" });
  r.define({ kind: "aggregate", name: "workflow_failures", description: "Workflow runs that failed.", object_type: "Workflow", aggregation: "count", filters: [{ property: "status", op: "eq", value: "failed" }], unit: "runs" });
  r.define({ kind: "ratio", name: "workflow_failure_rate", description: "Share of finished workflow runs that failed.", numerator: "workflow_failures", denominator: "workflow_runs", unit: "ratio" });
  r.define({ kind: "aggregate", name: "revenue_allocated_minor", description: "Revenue attributed to data contributions, in minor units; group by currency.", object_type: "RevenueAllocation", aggregation: "sum", property: "amount_minor", unit: "minor_units" });
  return r;
}
