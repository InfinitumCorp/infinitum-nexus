// © Infinitum Corporation®. All rights reserved.
/**
 * Databricks-style Unity Ontology implementation.
 * Extends the existing registry with schema versioning, metric/property definitions,
 * field-level lineage, and action types.
 */

import { Ontology as BaseOntology, type ObjectType, type LinkType, type OntologyObject, type Viewer, type Link } from "./ontology.ts";

export interface MetricDefinition {
  name: string;
  description: string;
  formula: string;
  governed: boolean;
}

export interface LineageEntry {
  upstream_id: string;
  upstream_field: string;
  downstream_id: string;
  downstream_field: string;
  timestamp: string;
}

export interface ActionType {
  name: string;
  description: string;
  parameters: Record<string, string>; // name -> type
  pre_conditions: (obj: OntologyObject) => boolean;
  policy_check: (v: Viewer, obj: OntologyObject) => boolean;
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;
const PARAM_TYPES = ["string", "number", "boolean"];

export class Ontology extends BaseOntology {
  private schema_version = "1.0.0";
  private metrics = new Map<string, MetricDefinition>();
  private lineage: LineageEntry[] = [];
  private actions = new Map<string, ActionType>();

  setSchemaVersion(v: string) {
    if (!SEMVER.test(v)) throw new Error(`invalid schema version: ${String(v)}`);
    this.schema_version = v;
  }

  getSchemaVersion(): string {
    return this.schema_version;
  }

  registerMetric(m: MetricDefinition) {
    if (!NAME.test(m.name)) throw new Error(`invalid metric name: ${String(m.name)}`);
    if (!m.formula || typeof m.formula !== "string") throw new Error(`metric ${m.name} needs a formula`);
    const prior = this.metrics.get(m.name);
    if (prior && prior.formula !== m.formula) throw new Error(`metric ${m.name} already has a different canonical formula`);
    this.metrics.set(m.name, { ...m });
  }

  getMetric(name: string): MetricDefinition | undefined {
    const m = this.metrics.get(name);
    return m ? { ...m } : undefined;
  }

  registerAction(a: ActionType) {
    if (!NAME.test(a.name)) throw new Error(`invalid action name: ${String(a.name)}`);
    if (!a.parameters || typeof a.parameters !== "object" || Array.isArray(a.parameters)) throw new Error(`action ${a.name} needs a parameters object`);
    if (typeof a.policy_check !== "function" || typeof a.pre_conditions !== "function") throw new Error(`action ${a.name} needs policy_check and pre_conditions functions`);
    for (const t of Object.values(a.parameters)) {
      if (!PARAM_TYPES.includes(t)) throw new Error(`unsupported parameter type: ${String(t)}`);
    }
    this.actions.set(a.name, a);
  }

  addLineage(e: LineageEntry) {
    for (const k of ["upstream_id", "upstream_field", "downstream_id", "downstream_field"] as const) {
      if (!e[k] || typeof e[k] !== "string") throw new Error(`lineage entry missing ${k}`);
    }
    if (Number.isNaN(Date.parse(e.timestamp))) throw new Error("lineage entry needs an ISO timestamp");
    this.lineage.push({ ...e });
  }

  /** Performs a dry-run of an action. */
  dryRunAction(v: Viewer, actionName: string, targetId: string, params: Record<string, any>): { allowed: boolean; reason?: string } {
    const action = this.actions.get(actionName);
    if (!action) return { allowed: false, reason: "Action not found" };

    const target = this.all(v.tenant_id).find(o => o.id === targetId);
    if (!target) return { allowed: false, reason: "Target not found" };

    for (const [name, type] of Object.entries(action.parameters)) {
      const val = params[name];
      if (val === undefined || val === null) return { allowed: false, reason: `Missing parameter: ${name}` };
      const ok = type === "number" ? typeof val === "number" && Number.isFinite(val) : typeof val === type;
      if (!ok) return { allowed: false, reason: `Parameter ${name} must be ${type}` };
    }
    for (const name of Object.keys(params)) {
      if (!(name in action.parameters)) return { allowed: false, reason: `Unknown parameter: ${name}` };
    }

    if (!action.policy_check(v, target)) return { allowed: false, reason: "Policy violation" };
    if (!action.pre_conditions(target)) return { allowed: false, reason: "Pre-conditions failed" };

    return { allowed: true };
  }

  /** Impact analysis: list everything downstream that depends on an object/field. */
  getImpact(objectId: string, field?: string): LineageEntry[] {
    return this.lineage.filter(l => 
        l.upstream_id === objectId && (!field || l.upstream_field === field)
    );
  }

  /** Transitive downstream closure of an object/field (cycle-safe, deterministic order). */
  getTransitiveImpact(objectId: string, field?: string): LineageEntry[] {
    const out: LineageEntry[] = [];
    const seen = new Set<string>();
    const queue: Array<[string, string | undefined]> = [[objectId, field]];
    while (queue.length) {
      const [id, f] = queue.shift()!;
      for (const l of this.getImpact(id, f)) {
        const key = `${l.upstream_id}\u0000${l.upstream_field}\u0000${l.downstream_id}\u0000${l.downstream_field}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(l);
        queue.push([l.downstream_id, l.downstream_field]);
      }
    }
    return out;
  }
}
