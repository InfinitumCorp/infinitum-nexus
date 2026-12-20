// © Infinitum Corporation®. All rights reserved.
/**
 * Lineage and provenance graph for the Infinitum Ontology (Unity Catalog style).
 *
 * Nodes are either containers (sources, datasets, transformations, object types, metrics,
 * consumers, agents) or fields that belong to a container (dataset columns, object-type
 * properties, derived attributes). Edges say "data flows from A to B", optionally via a
 * named transformation, and carry first/last-seen audit timestamps.
 *
 * Impact analysis follows edges downstream with these rules:
 *   - an edge out of a container means "depends on the whole container", so a change to
 *     any of its fields reaches that edge too;
 *   - reaching a container (via any edge) reaches all of its fields, at object granularity.
 * Upstream analysis is the mirror image. The graph is kept acyclic, sources take no
 * inputs and consumers/agents feed nothing, and every change is appended to an audit log.
 *
 * `lineageFromCatalog`, `lineageFromSchema`, `lineageFromMetrics` and `defaultLineage`
 * derive the graph from the platform's real catalog, schema registry and governed metrics,
 * so the lineage cannot drift from what the pipeline and metric engine actually compute.
 */
import { createHash } from "node:crypto";
import type { Catalog } from "./catalog.ts";
import type { OntologyRegistry } from "./ontology-registry.ts";
import type { Expr, MetricRegistry } from "./ontology-metrics.ts";
import { isConditional, type ObjectStore } from "./storage.ts";

export const LINEAGE_NODE_KINDS = [
  "source",
  "dataset",
  "column",
  "transformation",
  "object_type",
  "property",
  "derived_attribute",
  "metric",
  "consumer",
  "agent",
] as const;
export type LineageNodeKind = (typeof LINEAGE_NODE_KINDS)[number];

/** Field kinds and the container kind each must belong to. */
const FIELD_PARENT: Partial<Record<LineageNodeKind, LineageNodeKind>> = {
  column: "dataset",
  property: "object_type",
  derived_attribute: "object_type",
};
const SINKS: readonly LineageNodeKind[] = ["consumer", "agent"];
const MAX_DEPTH = 64;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.@:\-/]{0,127}$/;

export class LineageError extends Error {
  readonly problems: string[];
  constructor(message: string, problems: string[] = []) {
    super(problems.length ? `${message}: ${problems.join("; ")}` : message);
    this.name = "LineageError";
    this.problems = problems;
  }
}

export interface LineageNodeSpec {
  kind: LineageNodeKind;
  name: string;
  /** Required for fields: the id of the owning dataset or object type. */
  parent?: string;
  description?: string;
  owner?: string;
  tags?: Record<string, string>;
}

export interface LineageNode extends LineageNodeSpec {
  id: string;
  registered_at: string;
  updated_at: string;
}

export interface LineageEdgeSpec {
  from: string;
  to: string;
  /** Transformation, job or code version that moved the data. */
  via?: string;
  recorded_by?: string;
}

export interface LineageEdge extends LineageEdgeSpec {
  id: string;
  first_seen: string;
  last_seen: string;
}

export interface LineageAuditEntry {
  seq: number;
  at: string;
  action: "node_registered" | "node_updated" | "edge_recorded" | "edge_seen";
  target: string;
  actor?: string;
}

export interface ImpactEntry {
  node: LineageNode;
  depth: number;
  /** Node ids from the start to this node. */
  path: string[];
  /** "field" when every hop followed a field-level edge; "object" when a whole-container dependency was used. */
  granularity: "field" | "object";
}

export interface ImpactReport {
  root: LineageNode;
  direction: "downstream" | "upstream";
  entries: ImpactEntry[];
  by_kind: Partial<Record<LineageNodeKind, string[]>>;
  /** Consumers and agents affected (downstream only). */
  consumers: string[];
}

export interface LineageSnapshot {
  format: "infinitum.ontology.lineage/v1";
  saved_at: string;
  nodes: LineageNode[];
  edges: LineageEdge[];
  audit: LineageAuditEntry[];
  checksum: string;
}

/** Stable node id: `kind:name`, with fields scoped by their parent (`column:raw.events.subject_id`). */
export function lineageId(kind: LineageNodeKind, name: string, parent?: string): string {
  if (!parent) return `${kind}:${name}`;
  const parentName = parent.slice(parent.indexOf(":") + 1);
  return `${kind}:${parentName}.${name}`;
}

function edgeId(from: string, to: string, via?: string): string {
  return createHash("sha256").update(`${from}\u0000${to}\u0000${via ?? ""}`).digest("hex").slice(0, 24);
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

export interface LineageOptions {
  clock?: () => Date;
}

export interface TraversalOptions {
  max_depth?: number;
}

export class LineageGraph {
  private nodeMap = new Map<string, LineageNode>();
  private children = new Map<string, Set<string>>();
  private edgeMap = new Map<string, LineageEdge>();
  private out = new Map<string, Set<string>>();
  private in = new Map<string, Set<string>>();
  private log: LineageAuditEntry[] = [];
  private readonly clock: () => Date;

  constructor(opts: LineageOptions = {}) {
    this.clock = opts.clock ?? (() => new Date());
  }

  private now(): string {
    return this.clock().toISOString();
  }

  private audit(action: LineageAuditEntry["action"], target: string, at: string, actor?: string): void {
    this.log.push(Object.freeze({ seq: this.log.length + 1, at, action, target, ...(actor ? { actor } : {}) }));
  }

  /** Registers a node, or updates its description/owner/tags. Kind and parent never change. */
  addNode(spec: LineageNodeSpec, actor?: string): LineageNode {
    const p: string[] = [];
    if (!(LINEAGE_NODE_KINDS as readonly string[]).includes(spec?.kind)) p.push(`unknown kind ${JSON.stringify(spec?.kind)}`);
    if (typeof spec?.name !== "string" || !NAME.test(spec.name)) p.push(`invalid name ${JSON.stringify(spec?.name)}`);
    const parentKind = FIELD_PARENT[spec?.kind];
    if (parentKind) {
      const parent = spec.parent ? this.nodeMap.get(spec.parent) : undefined;
      if (!spec.parent) p.push(`${spec.kind} needs a parent ${parentKind}`);
      else if (!parent) p.push(`unknown parent ${spec.parent}`);
      else if (parent.kind !== parentKind) p.push(`${spec.kind} must belong to a ${parentKind}, not a ${parent.kind}`);
    } else if (spec?.parent !== undefined) p.push(`${spec.kind} cannot have a parent`);
    if (spec?.tags !== undefined && (typeof spec.tags !== "object" || Object.values(spec.tags).some((v) => typeof v !== "string")))
      p.push("tags must map strings to strings");
    if (p.length) throw new LineageError("invalid lineage node", p);

    const id = lineageId(spec.kind, spec.name, spec.parent);
    const at = this.now();
    const prev = this.nodeMap.get(id);
    if (prev) {
      const next: LineageNode = { ...prev, description: spec.description ?? prev.description, owner: spec.owner ?? prev.owner, tags: spec.tags ?? prev.tags };
      if (JSON.stringify(next) !== JSON.stringify(prev)) {
        next.updated_at = at;
        this.nodeMap.set(id, next);
        this.audit("node_updated", id, at, actor);
      }
      return clone(this.nodeMap.get(id)!);
    }
    const node: LineageNode = { id, kind: spec.kind, name: spec.name, registered_at: at, updated_at: at };
    if (spec.parent) node.parent = spec.parent;
    if (spec.description !== undefined) node.description = spec.description;
    if (spec.owner !== undefined) node.owner = spec.owner;
    if (spec.tags !== undefined) node.tags = { ...spec.tags };
    this.nodeMap.set(id, node);
    if (node.parent) {
      if (!this.children.has(node.parent)) this.children.set(node.parent, new Set());
      this.children.get(node.parent)!.add(id);
    }
    this.audit("node_registered", id, at, actor);
    return clone(node);
  }

  node(id: string): LineageNode | undefined {
    const n = this.nodeMap.get(id);
    return n ? clone(n) : undefined;
  }

  nodes(kind?: LineageNodeKind): LineageNode[] {
    return [...this.nodeMap.values()].filter((n) => !kind || n.kind === kind).sort((a, b) => a.id.localeCompare(b.id)).map(clone);
  }

  /** Fields declared on a container. */
  fieldsOf(id: string): LineageNode[] {
    return [...(this.children.get(id) ?? [])].sort().map((c) => clone(this.nodeMap.get(c)!));
  }

  private reaches(start: string, target: string): boolean {
    const seen = new Set<string>([start]);
    const stack = [start];
    while (stack.length) {
      const x = stack.pop()!;
      if (x === target) return true;
      for (const e of this.out.get(x) ?? []) {
        const to = this.edgeMap.get(e)!.to;
        if (!seen.has(to)) {
          seen.add(to);
          stack.push(to);
        }
      }
    }
    return false;
  }

  /** Records that data flows from `from` to `to`. Re-recording refreshes `last_seen`. */
  addEdge(spec: LineageEdgeSpec): LineageEdge {
    const p: string[] = [];
    const from = this.nodeMap.get(spec?.from);
    const to = this.nodeMap.get(spec?.to);
    if (!from) p.push(`unknown upstream node ${JSON.stringify(spec?.from)}`);
    if (!to) p.push(`unknown downstream node ${JSON.stringify(spec?.to)}`);
    if (spec?.via !== undefined && (typeof spec.via !== "string" || !NAME.test(spec.via))) p.push(`invalid via ${JSON.stringify(spec.via)}`);
    if (from && to) {
      if (from.id === to.id) p.push("a node cannot feed itself");
      if (from.parent === to.id || to.parent === from.id) p.push("a field and its own container cannot be linked");
      if (SINKS.includes(from.kind)) p.push(`${from.kind} nodes are sinks and feed nothing`);
      if (to.kind === "source") p.push("source nodes take no inputs");
      if (!p.length && this.reaches(to.id, from.id)) p.push(`edge ${from.id} -> ${to.id} would create a cycle`);
    }
    if (p.length) throw new LineageError("invalid lineage edge", p);

    const id = edgeId(spec.from, spec.to, spec.via);
    const at = this.now();
    const prev = this.edgeMap.get(id);
    if (prev) {
      prev.last_seen = at;
      this.audit("edge_seen", id, at, spec.recorded_by);
      return clone(prev);
    }
    const edge: LineageEdge = { id, from: spec.from, to: spec.to, first_seen: at, last_seen: at };
    if (spec.via !== undefined) edge.via = spec.via;
    if (spec.recorded_by !== undefined) edge.recorded_by = spec.recorded_by;
    this.edgeMap.set(id, edge);
    if (!this.out.has(edge.from)) this.out.set(edge.from, new Set());
    if (!this.in.has(edge.to)) this.in.set(edge.to, new Set());
    this.out.get(edge.from)!.add(id);
    this.in.get(edge.to)!.add(id);
    this.audit("edge_recorded", id, at, spec.recorded_by);
    return clone(edge);
  }

  edges(): LineageEdge[] {
    return [...this.edgeMap.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.id.localeCompare(b.id)).map(clone);
  }

  /** The append-only audit trail; entries are frozen copies. */
  auditLog(): readonly LineageAuditEntry[] {
    return [...this.log];
  }

  private walk(rootId: string, direction: "downstream" | "upstream", opts: TraversalOptions): ImpactEntry[] {
    const root = this.nodeMap.get(rootId);
    if (!root) throw new LineageError(`unknown lineage node ${JSON.stringify(rootId)}`);
    const maxDepth = opts.max_depth ?? MAX_DEPTH;
    if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_DEPTH) throw new LineageError(`max_depth must be an integer from 1 to ${MAX_DEPTH}`);
    const edgeSet = direction === "downstream" ? this.out : this.in;
    const other = (e: LineageEdge) => (direction === "downstream" ? e.to : e.from);

    // Members of a node: itself, plus (for a container) all its fields, plus (for a field) its
    // container's whole-object edges. `coarse` marks hops that rely on a whole-container edge.
    type Origin = { id: string; coarse: boolean };
    const origins = (id: string, wholeContainer: boolean): Origin[] => {
      const n = this.nodeMap.get(id)!;
      const out: Origin[] = [{ id, coarse: false }];
      if (wholeContainer) for (const c of this.children.get(id) ?? []) out.push({ id: c, coarse: false });
      if (n.parent) out.push({ id: n.parent, coarse: true });
      return out;
    };

    const best = new Map<string, ImpactEntry>();
    const skip = new Set<string>([rootId, ...(this.children.get(rootId) ?? [])]);
    let frontier: { id: string; path: string[]; coarse: boolean; whole: boolean }[] = [{ id: rootId, path: [rootId], coarse: false, whole: true }];
    for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
      const next: typeof frontier = [];
      for (const f of frontier) {
        for (const o of origins(f.id, f.whole)) {
          for (const eid of edgeSet.get(o.id) ?? []) {
            const e = this.edgeMap.get(eid)!;
            const target = other(e);
            if (skip.has(target)) continue;
            const tNode = this.nodeMap.get(target)!;
            const coarse = f.coarse || o.coarse || (!FIELD_PARENT[tNode.kind] && this.children.has(target)) || (!this.isField(o.id) && this.isField(target));
            const path = [...f.path, target];
            const seen = best.get(target);
            // A field-precise path beats any coarse one; otherwise the shortest path wins.
            const upgrade = seen !== undefined && !coarse && seen.granularity === "object";
            if (seen && !upgrade) continue;
            best.set(target, { node: clone(tNode), depth, path, granularity: coarse ? "object" : "field" });
            next.push({ id: target, path, coarse, whole: !this.isField(target) });
            // An edge into (or out of) a container concerns the container as a whole, so it reaches every field.
            if (!seen && !this.isField(target)) {
              for (const c of this.children.get(target) ?? []) {
                if (skip.has(c) || best.has(c)) continue;
                best.set(c, { node: clone(this.nodeMap.get(c)!), depth, path: [...path, c], granularity: "object" });
                next.push({ id: c, path: [...path, c], coarse: true, whole: false });
              }
            }
          }
        }
      }
      frontier = next;
    }
    return [...best.values()].sort((a, b) => a.depth - b.depth || a.node.id.localeCompare(b.node.id));
  }

  private isField(id: string): boolean {
    return FIELD_PARENT[this.nodeMap.get(id)!.kind] !== undefined;
  }

  downstream(id: string, opts: TraversalOptions = {}): ImpactEntry[] {
    return this.walk(id, "downstream", opts);
  }

  upstream(id: string, opts: TraversalOptions = {}): ImpactEntry[] {
    return this.walk(id, "upstream", opts);
  }

  /** Everything that depends on `id` (or that `id` depends on), grouped by kind. */
  impact(id: string, opts: TraversalOptions & { direction?: "downstream" | "upstream" } = {}): ImpactReport {
    const direction = opts.direction ?? "downstream";
    const entries = this.walk(id, direction, opts);
    const by_kind: ImpactReport["by_kind"] = {};
    for (const e of entries) (by_kind[e.node.kind] ??= []).push(e.node.id);
    const consumers = direction === "downstream" ? entries.filter((e) => SINKS.includes(e.node.kind)).map((e) => e.node.id) : [];
    return { root: clone(this.nodeMap.get(id)!), direction, entries, by_kind, consumers };
  }

  toJSON(): LineageSnapshot {
    const body = { format: "infinitum.ontology.lineage/v1" as const, saved_at: this.now(), nodes: this.nodes(), edges: this.edges(), audit: [...this.log] };
    return { ...body, checksum: checksumOf(body) };
  }

  /** Rebuilds a graph from a snapshot, re-validating every node and edge. */
  static fromJSON(snap: unknown, opts: LineageOptions = {}): LineageGraph {
    const s = snap as LineageSnapshot;
    if (!s || typeof s !== "object" || s.format !== "infinitum.ontology.lineage/v1") throw new LineageError("not a lineage snapshot");
    if (!Array.isArray(s.nodes) || !Array.isArray(s.edges) || !Array.isArray(s.audit)) throw new LineageError("malformed lineage snapshot");
    const { checksum, ...body } = s;
    if (checksum !== checksumOf(body)) throw new LineageError("lineage snapshot checksum mismatch");
    const g = new LineageGraph(opts);
    // Containers first so fields find their parents.
    const ordered = [...s.nodes].sort((a, b) => Number(Boolean(a.parent)) - Number(Boolean(b.parent)));
    for (const n of ordered) {
      g.addNode({ kind: n.kind, name: n.name, parent: n.parent, description: n.description, owner: n.owner, tags: n.tags });
      const got = g.nodeMap.get(n.id);
      if (!got) throw new LineageError(`node id ${JSON.stringify(n.id)} does not match its kind/name/parent`);
      got.registered_at = n.registered_at;
      got.updated_at = n.updated_at;
    }
    for (const e of s.edges) {
      g.addEdge({ from: e.from, to: e.to, via: e.via, recorded_by: e.recorded_by });
      const got = g.edgeMap.get(edgeId(e.from, e.to, e.via))!;
      got.first_seen = e.first_seen;
      got.last_seen = e.last_seen;
    }
    s.audit.forEach((a, i) => {
      if (a?.seq !== i + 1) throw new LineageError("lineage audit log is not contiguous");
    });
    g.log = s.audit.map((a) => Object.freeze({ ...a }));
    return g;
  }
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

function checksumOf(body: unknown): string {
  return createHash("sha256").update(canonical(body)).digest("hex");
}

/** Saves and loads the lineage graph as one JSON document in the platform's ObjectStore. */
export class LineageStore {
  private etag: string | null | undefined;
  private store: ObjectStore;
  readonly key: string;
  constructor(store: ObjectStore, key = "ontology/lineage.json") {
    this.store = store;
    this.key = key;
  }

  async save(g: LineageGraph): Promise<LineageSnapshot> {
    const snap = g.toJSON();
    const bytes = new TextEncoder().encode(JSON.stringify(snap));
    if (isConditional(this.store)) {
      if (this.etag === undefined) this.etag = (await this.store.getWithEtag(this.key))?.etag ?? null;
      await this.store.putIf(this.key, bytes, this.etag);
      this.etag = (await this.store.getWithEtag(this.key))?.etag ?? null;
    } else {
      await this.store.put(this.key, bytes);
    }
    return snap;
  }

  async load(opts: LineageOptions = {}): Promise<LineageGraph> {
    let bytes: Uint8Array | undefined;
    if (isConditional(this.store)) {
      const got = await this.store.getWithEtag(this.key);
      this.etag = got?.etag ?? null;
      bytes = got?.bytes;
    } else {
      bytes = await this.store.get(this.key);
    }
    if (!bytes) return new LineageGraph(opts);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new LineageError("lineage snapshot is not valid JSON");
    }
    return LineageGraph.fromJSON(parsed, opts);
  }
}

// ---------------------------------------------------------------------------------------
// Derivation from the platform's real metadata.

/** Datasets become nodes; each dataset's declared upstreams become edges via its transformation version. */
export function lineageFromCatalog(g: LineageGraph, catalog: Catalog): void {
  const list = catalog.list();
  for (const d of list) g.addNode({ kind: "dataset", name: d.id, description: d.description, owner: d.owners[0], tags: { zone: d.zone, classification: d.classification } });
  for (const d of list) for (const up of d.upstream) g.addEdge({ from: lineageId("dataset", up), to: lineageId("dataset", d.id), via: d.transformation_version, recorded_by: "catalog" });
}

/** Object types and their declared properties become nodes. */
export function lineageFromSchema(g: LineageGraph, schema: OntologyRegistry): void {
  for (const t of schema.objectTypes()) {
    const parent = g.addNode({ kind: "object_type", name: t.name, description: t.description, tags: { schema_version: String(t.version) } }).id;
    for (const p of t.properties) g.addNode({ kind: "property", name: p.name, parent, description: p.description, tags: { kind: p.kind } });
  }
}

function exprFields(e: Expr, out: Set<string>): Set<string> {
  if ("prop" in e) out.add(e.prop);
  else if ("op" in e) for (const a of e.args) exprFields(a, out);
  return out;
}

/**
 * Derived attributes and governed metrics become nodes, with an edge from every field
 * their canonical computation reads (expression inputs, aggregated property, filters).
 * Call `lineageFromSchema` first.
 */
export function lineageFromMetrics(g: LineageGraph, metrics: MetricRegistry): void {
  const snap = metrics.toJSON();
  const field = (type: string, name: string): string => {
    const parent = lineageId("object_type", type);
    if (!g.node(parent)) throw new LineageError(`object type ${type} is not in the lineage graph; call lineageFromSchema first`);
    if (name === "id") return parent;
    const derived = lineageId("derived_attribute", name, parent);
    if (g.node(derived)) return derived;
    const prop = lineageId("property", name, parent);
    if (!g.node(prop)) throw new LineageError(`${type}.${name} is not a declared property`);
    return prop;
  };
  for (const d of snap.derived) {
    const parent = lineageId("object_type", d.object_type);
    const id = g.addNode({ kind: "derived_attribute", name: d.name, parent, description: d.description, tags: { version: String(d.version) } }).id;
    for (const p of exprFields(d.expr, new Set())) g.addEdge({ from: field(d.object_type, p), to: id, via: `derived@${d.version}`, recorded_by: "metrics" });
  }
  for (const m of snap.metrics) g.addNode({ kind: "metric", name: m.name, description: m.description, owner: m.owner, tags: { version: String(m.version), unit: m.unit ?? "" } });
  for (const m of snap.metrics) {
    const to = lineageId("metric", m.name);
    const via = `metric@${m.version}`;
    if (m.kind === "ratio") {
      g.addEdge({ from: lineageId("metric", m.numerator), to, via, recorded_by: "metrics" });
      g.addEdge({ from: lineageId("metric", m.denominator), to, via, recorded_by: "metrics" });
      continue;
    }
    const inputs = new Set<string>();
    inputs.add(m.property ? field(m.object_type, m.property) : lineageId("object_type", m.object_type));
    for (const f of m.filters ?? []) inputs.add(field(m.object_type, f.property));
    for (const from of inputs) g.addEdge({ from, to, via, recorded_by: "metrics" });
  }
}

/**
 * The platform's real end-to-end lineage: gateway -> raw.events -> normalized.events ->
 * pipeline -> ontology objects -> curated.files -> metrics. Column names match the
 * normalized and curated rows the pipeline writes (see pipeline.ts).
 */
export function defaultLineage(deps: { catalog: Catalog; schema: OntologyRegistry; metrics?: MetricRegistry }, opts: LineageOptions = {}): LineageGraph {
  const g = new LineageGraph(opts);
  g.addNode({ kind: "source", name: "collection-gateway", description: "Signed event envelopes from every Infinitum product." });
  lineageFromCatalog(g, deps.catalog);
  lineageFromSchema(g, deps.schema);
  const raw = lineageId("dataset", "raw.events");
  const normalized = lineageId("dataset", "normalized.events");
  const curated = lineageId("dataset", "curated.files");
  if (g.node(raw)) g.addEdge({ from: lineageId("source", "collection-gateway"), to: raw, via: "gateway@1.0.0", recorded_by: "pipeline" });
  if (g.node(normalized)) {
    const pipe = g.addNode({ kind: "transformation", name: "pipeline.apply", description: "Applies normalized events to the ontology." }).id;
    const fileProps = ["size_bytes", "media_type", "version", "folder_id"];
    for (const c of ["event_id", "tenant_id", "product", "event_type", "occurred_at", "subject_id", "object_id", "classification", ...fileProps.map((p) => `p_${p}`)]) {
      g.addNode({ kind: "column", name: c, parent: normalized });
    }
    g.addEdge({ from: normalized, to: pipe, recorded_by: "pipeline" });
    const file = lineageId("object_type", "File");
    const account = lineageId("object_type", "Account");
    if (g.node(account)) g.addEdge({ from: lineageId("column", "subject_id", normalized), to: account, via: "pipeline.apply", recorded_by: "pipeline" });
    if (g.node(file)) {
      g.addEdge({ from: pipe, to: file, recorded_by: "pipeline" });
      for (const p of fileProps) {
        const prop = lineageId("property", p, file);
        if (g.node(prop)) g.addEdge({ from: lineageId("column", `p_${p}`, normalized), to: prop, via: "pipeline.apply", recorded_by: "pipeline" });
      }
      if (g.node(curated)) {
        const cols: Record<string, string | null> = { file_id: null, owner: null, readers: null, size_bytes: "size_bytes", media_type: "media_type", version: "version", updated_at: null };
        for (const [col, prop] of Object.entries(cols)) {
          const cid = g.addNode({ kind: "column", name: col, parent: curated }).id;
          g.addEdge({ from: prop ? lineageId("property", prop, file) : file, to: cid, via: "curate-files@1.0.0", recorded_by: "pipeline" });
        }
      }
    }
  }
  if (deps.metrics) lineageFromMetrics(g, deps.metrics);
  return g;
}
