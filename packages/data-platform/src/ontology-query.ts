// © Infinitum Corporation®. All rights reserved.
/**
 * Query engine and persistence for the Infinitum Ontology.
 *
 * - `findObjects`: filtered object search over typed properties (eq/ne/lt/lte/gt/gte/in/
 *   contains/exists), ordered and paged, only over objects the viewer may read.
 * - `neighbours`: one-hop link traversal, by link type and direction.
 * - `traverse`: breadth-first expansion up to a depth limit.
 * - `findPaths`: every simple path between two objects up to a depth limit.
 *   Traversal never passes through an object the viewer cannot read, so links cannot leak
 *   the existence of hidden objects.
 * - `OntologySnapshotStore`: saves and loads the whole ontology as one JSON document in the
 *   platform's ObjectStore (filesystem, memory, S3/R2), with a SHA-256 checksum and
 *   compare-and-swap when the store supports it.
 */
import { createHash } from "node:crypto";
import { LINK_TYPES, OBJECT_TYPES, Ontology, type Link, type LinkType, type ObjectType, type OntologyObject, type Viewer } from "./ontology.ts";
import type { OntologyRegistry } from "./ontology-registry.ts";
import { isConditional, type ObjectStore } from "./storage.ts";

export class OntologyQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OntologyQueryError";
  }
}

type Scalar = string | number | boolean | null;

export type QueryFilterOp = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "in" | "contains" | "exists";
export const QUERY_FILTER_OPS: readonly QueryFilterOp[] = ["eq", "ne", "lt", "lte", "gt", "gte", "in", "contains", "exists"];

export interface PropertyFilter {
  property: string;
  op: QueryFilterOp;
  value?: Scalar | Scalar[];
}

export interface FindQuery {
  type?: ObjectType;
  where?: PropertyFilter[];
  /** A property name, or `updated_at` / `id`. Prefix with `-` for descending. */
  orderBy?: string;
  limit?: number;
  offset?: number;
}

export interface FindResult {
  objects: OntologyObject[];
  total: number;
}

export const MAX_LIMIT = 500;
export const MAX_DEPTH = 6;
export const MAX_PATHS = 100;

/** `Type:id` reference as used by links. */
export function refOf(o: Pick<OntologyObject, "type" | "id">): string {
  return `${o.type}:${o.id}`;
}

export function parseRef(ref: string): { type: ObjectType; id: string } {
  const i = ref.indexOf(":");
  const type = (i > 0 ? ref.slice(0, i) : "") as ObjectType;
  const id = i > 0 ? ref.slice(i + 1) : "";
  if (!(OBJECT_TYPES as readonly string[]).includes(type) || !id) throw new OntologyQueryError(`invalid object reference: ${ref}`);
  return { type, id };
}

function fieldOf(o: OntologyObject, name: string): Scalar | undefined {
  if (name === "id") return o.id;
  if (name === "updated_at") return o.updated_at;
  if (name === "owner") return o.owner;
  if (name === "classification") return o.classification;
  return Object.prototype.hasOwnProperty.call(o.properties, name) ? o.properties[name] : undefined;
}

function compare(a: Scalar | undefined, b: Scalar | undefined): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return 1; // nulls last
  if (b === undefined || b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function checkFilter(f: PropertyFilter): void {
  if (!f || typeof f.property !== "string" || !f.property) throw new OntologyQueryError("filter needs a property name");
  if (!QUERY_FILTER_OPS.includes(f.op)) throw new OntologyQueryError(`unknown filter op: ${String(f.op)}`);
  if (f.op === "in" && !Array.isArray(f.value)) throw new OntologyQueryError(`filter ${f.property} in: value must be an array`);
  if (f.op !== "in" && f.op !== "exists" && Array.isArray(f.value)) throw new OntologyQueryError(`filter ${f.property} ${f.op}: value must be a scalar`);
  if ((f.op === "lt" || f.op === "lte" || f.op === "gt" || f.op === "gte") && (f.value === null || f.value === undefined)) {
    throw new OntologyQueryError(`filter ${f.property} ${f.op}: needs a value`);
  }
}

export function matches(o: OntologyObject, f: PropertyFilter): boolean {
  const v = fieldOf(o, f.property);
  switch (f.op) {
    case "exists":
      return (f.value === false) === (v === undefined || v === null);
    case "eq":
      return v === f.value;
    case "ne":
      return v !== f.value;
    case "in":
      return (f.value as Scalar[]).includes(v as Scalar);
    case "contains":
      return typeof v === "string" && typeof f.value === "string" && v.toLowerCase().includes(f.value.toLowerCase());
    default: {
      if (v === undefined || v === null || typeof v !== typeof f.value) return false;
      const c = compare(v, f.value as Scalar);
      return f.op === "lt" ? c < 0 : f.op === "lte" ? c <= 0 : f.op === "gt" ? c > 0 : c >= 0;
    }
  }
}

/** NaN would defeat every comparison below (traverse would become unbounded); fall back to the default. */
function finiteOr(n: number | undefined, dflt: number): number {
  return n === undefined || Number.isNaN(n) ? dflt : n;
}

/** Filtered, ordered, paged search over the objects the viewer may read. */
export function findObjects(ont: Ontology, v: Viewer, q: FindQuery = {}): FindResult {
  if (q.type !== undefined && !(OBJECT_TYPES as readonly string[]).includes(q.type)) throw new OntologyQueryError(`unknown object type: ${q.type}`);
  const where = q.where ?? [];
  where.forEach(checkFilter);
  const limit = Math.min(Math.max(0, Math.floor(finiteOr(q.limit, 50))), MAX_LIMIT);
  const offset = Math.max(0, Math.floor(finiteOr(q.offset, 0)));
  if (ont.registry && q.type) {
    const def = ont.registry.objectType(q.type);
    const known = new Set(["id", "updated_at", "owner", "classification", ...(def?.properties ?? []).map((p) => p.name)]);
    for (const f of where) if (def?.strict && !known.has(f.property)) throw new OntologyQueryError(`${q.type} has no property ${f.property}`);
  }
  const hits = ont.all(v.tenant_id, q.type).filter((o) => ont.canRead(v, o) && where.every((f) => matches(o, f)));
  const desc = q.orderBy?.startsWith("-") ?? false;
  const key = q.orderBy ? q.orderBy.replace(/^-/, "") : undefined;
  hits.sort((a, b) => {
    if (key) {
      const av = fieldOf(a, key);
      const bv = fieldOf(b, key);
      // Nulls stay last in both directions.
      const nullA = av === undefined || av === null;
      const nullB = bv === undefined || bv === null;
      if (nullA !== nullB) return nullA ? 1 : -1;
      const c = compare(av, bv);
      if (c) return desc ? -c : c;
    }
    return compare(refOf(a), refOf(b));
  });
  return { objects: hits.slice(offset, offset + limit), total: hits.length };
}

export type Direction = "out" | "in" | "both";

export interface Neighbour {
  link: Link;
  direction: "out" | "in";
  object: OntologyObject;
}

export interface TraverseOptions {
  linkTypes?: LinkType[];
  direction?: Direction;
}

function checkLinkTypes(types: LinkType[] | undefined): void {
  for (const t of types ?? []) if (!(LINK_TYPES as readonly string[]).includes(t)) throw new OntologyQueryError(`unknown link type: ${t}`);
}

function checkDepth(d: number): number {
  if (!Number.isInteger(d) || d < 1 || d > MAX_DEPTH) throw new OntologyQueryError(`depth must be an integer between 1 and ${MAX_DEPTH}`);
  return d;
}

/** Adjacency over the viewer's tenant, built once per query. */
class Graph {
  private out = new Map<string, Link[]>();
  private in = new Map<string, Link[]>();
  private ont: Ontology;
  private v: Viewer;
  constructor(ont: Ontology, v: Viewer) {
    this.ont = ont;
    this.v = v;
    for (const l of ont.allLinks(v.tenant_id)) {
      (this.out.get(l.from) ?? this.out.set(l.from, []).get(l.from)!).push(l);
      (this.in.get(l.to) ?? this.in.set(l.to, []).get(l.to)!).push(l);
    }
  }
  visible(ref: string): OntologyObject | undefined {
    const { type, id } = parseRef(ref);
    return this.ont.get(this.v, type, id);
  }
  step(ref: string, opts: TraverseOptions): Neighbour[] {
    const dir = opts.direction ?? "both";
    const types = opts.linkTypes?.length ? new Set(opts.linkTypes) : undefined;
    const res: Neighbour[] = [];
    const add = (l: Link, d: "out" | "in") => {
      if (types && !types.has(l.type)) return;
      let other: OntologyObject | undefined;
      try {
        other = this.visible(d === "out" ? l.to : l.from);
      } catch {
        return; // malformed far end: never surfaced
      }
      if (other) res.push({ link: { ...l }, direction: d, object: other });
    };
    if (dir !== "in") for (const l of this.out.get(ref) ?? []) add(l, "out");
    if (dir !== "out") for (const l of this.in.get(ref) ?? []) add(l, "in");
    res.sort((a, b) => compare(a.link.type + refOf(a.object), b.link.type + refOf(b.object)));
    return res;
  }
}

/** One-hop neighbours of a readable object. Unreadable start or far ends yield nothing. */
export function neighbours(ont: Ontology, v: Viewer, start: string, opts: TraverseOptions = {}): Neighbour[] {
  checkLinkTypes(opts.linkTypes);
  const g = new Graph(ont, v);
  if (!g.visible(start)) return [];
  return g.step(start, opts);
}

export interface TraverseHit {
  object: OntologyObject;
  depth: number;
  /** The link that first reached this object (breadth-first, so on a shortest path). */
  via: Link;
}

/** Breadth-first expansion from `start` up to `depth` hops; each object appears once. */
export function traverse(ont: Ontology, v: Viewer, start: string, depth: number, opts: TraverseOptions & { limit?: number } = {}): TraverseHit[] {
  checkLinkTypes(opts.linkTypes);
  checkDepth(depth);
  const limit = Math.min(Math.max(1, Math.floor(finiteOr(opts.limit, MAX_LIMIT))), MAX_LIMIT);
  const g = new Graph(ont, v);
  if (!g.visible(start)) return [];
  const seen = new Set([start]);
  const out: TraverseHit[] = [];
  let frontier = [start];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: string[] = [];
    for (const ref of frontier) {
      for (const n of g.step(ref, opts)) {
        const r = refOf(n.object);
        if (seen.has(r)) continue;
        seen.add(r);
        out.push({ object: n.object, depth: d, via: n.link });
        if (out.length >= limit) return out;
        next.push(r);
      }
    }
    frontier = next;
  }
  return out;
}

export interface PathStep {
  link: Link;
  direction: "out" | "in";
}

export interface OntologyPath {
  refs: string[];
  steps: PathStep[];
}

/** Every simple path from `from` to `to` with at most `maxDepth` links, shortest first. */
export function findPaths(ont: Ontology, v: Viewer, from: string, to: string, maxDepth: number, opts: TraverseOptions & { maxPaths?: number } = {}): OntologyPath[] {
  checkLinkTypes(opts.linkTypes);
  checkDepth(maxDepth);
  const maxPaths = Math.min(Math.max(1, Math.floor(finiteOr(opts.maxPaths, MAX_PATHS))), MAX_PATHS);
  const g = new Graph(ont, v);
  if (!g.visible(from) || !g.visible(to)) return [];
  const found: OntologyPath[] = [];
  const refs = [from];
  const steps: PathStep[] = [];
  const onPath = new Set([from]);
  const walk = (cur: string): void => {
    if (found.length >= maxPaths) return;
    if (cur === to && steps.length) {
      found.push({ refs: [...refs], steps: steps.map((s) => ({ ...s, link: { ...s.link } })) });
      return;
    }
    if (steps.length >= maxDepth) return;
    for (const n of g.step(cur, opts)) {
      const r = refOf(n.object);
      if (onPath.has(r)) continue;
      onPath.add(r);
      refs.push(r);
      steps.push({ link: n.link, direction: n.direction });
      walk(r);
      steps.pop();
      refs.pop();
      onPath.delete(r);
      if (found.length >= maxPaths) return;
    }
  };
  if (from !== to) walk(from);
  found.sort((a, b) => a.steps.length - b.steps.length || compare(a.refs.join(">"), b.refs.join(">")));
  return found;
}

// ---------------------------------------------------------------- persistence

export const SNAPSHOT_FORMAT = "infinitum.ontology.snapshot/v1";

export interface OntologySnapshot {
  format: typeof SNAPSHOT_FORMAT;
  saved_at: string;
  /** SHA-256 over the canonical JSON of `{ objects, links }`. */
  checksum: string;
  objects: OntologyObject[];
  links: Link[];
}

function checksumOf(data: { objects: OntologyObject[]; links: Link[] }): string {
  return createHash("sha256").update(JSON.stringify({ objects: data.objects, links: data.links })).digest("hex");
}

function isScalar(x: unknown): x is Scalar {
  return x === null || typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x));
}

function assertShape(snap: unknown): asserts snap is OntologySnapshot {
  const s = snap as Partial<OntologySnapshot> | null;
  if (!s || typeof s !== "object" || s.format !== SNAPSHOT_FORMAT) throw new OntologyQueryError("not an ontology snapshot");
  if (!Array.isArray(s.objects) || !Array.isArray(s.links) || typeof s.checksum !== "string") throw new OntologyQueryError("snapshot is missing objects, links or checksum");
  for (const o of s.objects) {
    const ok =
      o &&
      (OBJECT_TYPES as readonly string[]).includes(o.type) &&
      typeof o.id === "string" &&
      o.id &&
      typeof o.tenant_id === "string" &&
      o.tenant_id &&
      Array.isArray(o.readers) &&
      o.readers.every((r) => typeof r === "string") &&
      (o.owner === null || typeof o.owner === "string") &&
      typeof o.classification === "string" &&
      o.properties &&
      typeof o.properties === "object" &&
      !Array.isArray(o.properties) &&
      Object.values(o.properties).every(isScalar) &&
      Array.isArray(o.source_events) &&
      typeof o.updated_at === "string";
    if (!ok) throw new OntologyQueryError(`snapshot holds a malformed object: ${JSON.stringify(o)?.slice(0, 120)}`);
  }
  for (const l of s.links) {
    const ok = l && (LINK_TYPES as readonly string[]).includes(l.type) && typeof l.from === "string" && typeof l.to === "string" && typeof l.tenant_id === "string" && l.tenant_id;
    if (!ok) throw new OntologyQueryError(`snapshot holds a malformed link: ${JSON.stringify(l)?.slice(0, 120)}`);
    parseRef(l.from);
    parseRef(l.to);
  }
}

export function snapshotOf(ont: Ontology, now: Date = new Date()): OntologySnapshot {
  const data = ont.toJSON();
  return { format: SNAPSHOT_FORMAT, saved_at: now.toISOString(), checksum: checksumOf(data), ...data };
}

/** Validates shape and checksum, then rebuilds (re-validating against the registry, if given). */
export function restoreSnapshot(snap: unknown, opts: { registry?: OntologyRegistry } = {}): Ontology {
  assertShape(snap);
  if (checksumOf(snap) !== snap.checksum) throw new OntologyQueryError("snapshot checksum mismatch");
  return Ontology.fromJSON(snap, opts);
}

/** Persists the ontology as one JSON document in an ObjectStore. */
export class OntologySnapshotStore {
  private etag: string | null | undefined;
  private store: ObjectStore;
  readonly key: string;
  private clock: () => Date;
  constructor(store: ObjectStore, key = "ontology/snapshot.json", clock: () => Date = () => new Date()) {
    this.store = store;
    this.key = key;
    this.clock = clock;
  }

  async save(ont: Ontology): Promise<OntologySnapshot> {
    const snap = snapshotOf(ont, this.clock());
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

  /** Loads the saved ontology, or an empty one when nothing is stored yet. */
  async load(opts: { registry?: OntologyRegistry } = {}): Promise<Ontology> {
    let bytes: Uint8Array | undefined;
    if (isConditional(this.store)) {
      const got = await this.store.getWithEtag(this.key);
      this.etag = got?.etag ?? null;
      bytes = got?.bytes;
    } else {
      bytes = await this.store.get(this.key);
    }
    if (!bytes) return new Ontology(opts);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new OntologyQueryError("snapshot is not valid JSON");
    }
    return restoreSnapshot(parsed, opts);
  }
}
