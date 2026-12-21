// © Infinitum Corporation®. All rights reserved.
/**
 * The Infinitum Ontology: typed objects and links built from curated data, with access
 * that follows the source system's permissions. A file object is visible to its owner and
 * to the people it is shared with in the same tenant, nothing else.
 *
 * The search index is a derived index (an inverted index in the style of Elasticsearch,
 * filtered by permission at query time). Deleting an object removes it, its links and its
 * index entries together.
 */
import type { Classification } from "./envelope.ts";
import type { OntologyRegistry } from "./ontology-registry.ts";

export const OBJECT_TYPES = [
  "Account",
  "Organization",
  "Product",
  "File",
  "Dataset",
  "Event",
  "Workflow",
  "Device",
  "Source",
  "Permission",
  "License",
  "RevenueAllocation",
] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export const LINK_TYPES = ["owns", "shared_with", "member_of", "derived_from", "licensed_by", "produced_by"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export interface OntologyObject {
  type: ObjectType;
  id: string;
  tenant_id: string;
  /** Pseudonymous subject ids that may read this object. Empty = every tenant member. */
  readers: string[];
  owner: string | null;
  classification: Classification;
  properties: Record<string, string | number | boolean | null>;
  /** Raw event ids this object was built from. */
  source_events: string[];
  updated_at: string;
}

/** One change to the ontology, journaled so a serving copy (Postgres) can follow it. */
export type OntologyChange =
  | { op: "upsert"; object: OntologyObject }
  | { op: "delete"; type: ObjectType; id: string; tenant_id: string }
  | { op: "link"; link: Link }
  | { op: "unlink"; link: Link };

export interface Link {
  type: LinkType;
  from: string;
  to: string;
  tenant_id: string;
}

/** Who is asking: a tenant and a pseudonymous subject, resolved from a verified Cumulus ID session. */
export interface Viewer {
  tenant_id: string;
  subject_id: string;
}

function ref(type: ObjectType, id: string, tenant: string): string {
  return `${tenant}\u0000${type}\u0000${id}`;
}

function tokens(o: OntologyObject): string[] {
  const out = new Set<string>([o.type.toLowerCase(), o.id.toLowerCase()]);
  for (const [k, v] of Object.entries(o.properties)) {
    if (typeof v === "string") for (const t of v.toLowerCase().split(/[^a-z0-9]+/)) if (t) out.add(t);
    out.add(k.toLowerCase());
  }
  return [...out];
}

export class Ontology {
  private objects = new Map<string, OntologyObject>();
  private links: Link[] = [];
  private index = new Map<string, Set<string>>();
  private journal: OntologyChange[] = [];
  /** When set, every upsert and link is validated against the governed schema. */
  readonly registry: OntologyRegistry | undefined;

  constructor(opts: { registry?: OntologyRegistry } = {}) {
    this.registry = opts.registry;
  }

  /** Returns and clears the changes since the last call. */
  drainChanges(): OntologyChange[] {
    const out = this.journal;
    this.journal = [];
    return out;
  }

  canRead(v: Viewer, o: OntologyObject): boolean {
    if (o.tenant_id !== v.tenant_id) return false;
    if (o.owner === v.subject_id) return true;
    return o.readers.length === 0 ? o.owner === null : o.readers.includes(v.subject_id);
  }

  private unindex(key: string): void {
    for (const set of this.index.values()) set.delete(key);
  }

  private reindex(key: string, o: OntologyObject): void {
    this.unindex(key);
    for (const t of tokens(o)) {
      let s = this.index.get(t);
      if (!s) this.index.set(t, (s = new Set()));
      s.add(key);
    }
  }

  upsert(o: OntologyObject): OntologyObject {
    const key = ref(o.type, o.id, o.tenant_id);
    const prev = this.objects.get(key);
    const merged: OntologyObject = prev
      ? {
          ...prev,
          ...o,
          properties: { ...prev.properties, ...o.properties },
          source_events: [...new Set([...prev.source_events, ...o.source_events])],
        }
      : o;
    this.registry?.assertObject(merged);
    this.objects.set(key, merged);
    this.reindex(key, merged);
    this.journal.push({ op: "upsert", object: merged });
    return merged;
  }

  /** Internal read without permission checks, for pipelines only. */
  raw(type: ObjectType, id: string, tenant: string): OntologyObject | undefined {
    return this.objects.get(ref(type, id, tenant));
  }

  get(v: Viewer, type: ObjectType, id: string): OntologyObject | undefined {
    const o = this.objects.get(ref(type, id, v.tenant_id));
    return o && this.canRead(v, o) ? o : undefined;
  }

  link(l: Link): void {
    if (!this.links.some((x) => x.type === l.type && x.from === l.from && x.to === l.to && x.tenant_id === l.tenant_id)) {
      this.registry?.assertLink(l, this.links);
      this.links.push(l);
      this.journal.push({ op: "link", link: l });
    }
  }

  unlink(pred: (l: Link) => boolean): void {
    const keep: Link[] = [];
    for (const l of this.links) {
      if (pred(l)) this.journal.push({ op: "unlink", link: l });
      else keep.push(l);
    }
    this.links = keep;
  }

  linksOf(v: Viewer, type: ObjectType, id: string): Link[] {
    if (!this.get(v, type, id)) return [];
    const k = `${type}:${id}`;
    return this.links.filter((l) => l.tenant_id === v.tenant_id && (l.from === k || l.to === k));
  }

  /** Removes the object, every link touching it and its search-index entries. */
  delete(type: ObjectType, id: string, tenant: string): boolean {
    const key = ref(type, id, tenant);
    if (!this.objects.delete(key)) return false;
    this.unindex(key);
    const k = `${type}:${id}`;
    this.unlink((l) => l.tenant_id === tenant && (l.from === k || l.to === k));
    this.journal.push({ op: "delete", type, id, tenant_id: tenant });
    return true;
  }

  /** Full-text-ish search over authorized objects: every query term must match. */
  search(v: Viewer, q: string, opts: { type?: ObjectType; limit?: number } = {}): OntologyObject[] {
    const terms = q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (!terms.length) return [];
    let hits: Set<string> | undefined;
    for (const t of terms) {
      const s = this.index.get(t) ?? new Set<string>();
      hits = hits ? new Set([...hits].filter((k) => s.has(k))) : new Set(s);
    }
    const out: OntologyObject[] = [];
    for (const k of hits ?? []) {
      const o = this.objects.get(k);
      if (o && (!opts.type || o.type === opts.type) && this.canRead(v, o)) out.push(o);
    }
    out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    // A negative limit would make slice() drop trailing items; NaN would return none.
    const limit = Number.isFinite(opts.limit) ? Math.max(0, Math.floor(opts.limit!)) : 50;
    return out.slice(0, limit);
  }

  /** Number of index entries, for tests and metrics. */
  indexSize(): number {
    let n = 0;
    for (const s of this.index.values()) n += s.size;
    return n;
  }

  all(tenant: string, type?: ObjectType): OntologyObject[] {
    return [...this.objects.values()].filter((o) => o.tenant_id === tenant && (!type || o.type === type));
  }

  /** Every link in a tenant (copies), without permission checks, for pipelines and the query engine. */
  allLinks(tenant: string): Link[] {
    return this.links.filter((l) => l.tenant_id === tenant).map((l) => ({ ...l }));
  }

  /** Distinct tenant ids that hold at least one object or link. */
  tenants(): string[] {
    const out = new Set<string>();
    for (const o of this.objects.values()) out.add(o.tenant_id);
    for (const l of this.links) out.add(l.tenant_id);
    return [...out].sort();
  }

  /** Plain-JSON image of every object and link, in a stable order. */
  toJSON(): { objects: OntologyObject[]; links: Link[] } {
    const objects = [...this.objects.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, o]) => structuredClone(o));
    const links = this.links.map((l) => ({ ...l }));
    return { objects, links };
  }

  /**
   * Rebuilds an ontology from `toJSON()` output. Objects and links go through `upsert` and
   * `link`, so a registry re-validates them. The change journal starts empty.
   */
  static fromJSON(data: { objects: OntologyObject[]; links: Link[] }, opts: { registry?: OntologyRegistry } = {}): Ontology {
    const o = new Ontology(opts);
    for (const obj of data.objects) o.upsert(structuredClone(obj));
    for (const l of data.links) o.link({ ...l });
    o.drainChanges();
    return o;
  }
}
