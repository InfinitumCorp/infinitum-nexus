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

export class Ontology extends BaseOntology {
  private schema_version = "1.0.0";
  private metrics = new Map<string, MetricDefinition>();
  private lineage: LineageEntry[] = [];
  private actions = new Map<string, ActionType>();

  setSchemaVersion(v: string) {
    this.schema_version = v;
  }

  getSchemaVersion(): string {
    return this.schema_version;
  }

  registerMetric(m: MetricDefinition) {
    this.metrics.set(m.name, m);
  }

  registerAction(a: ActionType) {
    this.actions.set(a.name, a);
  }

  addLineage(e: LineageEntry) {
    this.lineage.push(e);
  }

  /** Performs a dry-run of an action. */
  dryRunAction(v: Viewer, actionName: string, targetId: string, params: Record<string, any>): { allowed: boolean; reason?: string } {
    const action = this.actions.get(actionName);
    if (!action) return { allowed: false, reason: "Action not found" };

    const target = this.all(v.tenant_id).find(o => o.id === targetId);
    if (!target) return { allowed: false, reason: "Target not found" };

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
}
