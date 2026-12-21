// © Infinitum Corporation®. All rights reserved.
export * from "./envelope.ts";
export * from "./schemas.ts";
export * from "./policy.ts";
export * from "./storage.ts";
export * from "./table.ts";
export * from "./lakehouse.ts";
export * from "./pii.ts";
export * from "./quality.ts";
export * from "./catalog.ts";
export * from "./ontology.ts";
export * from "./ontology-registry.ts";
export * from "./ontology-metrics.ts";
export * from "./ontology-query.ts";
export * from "./ontology-lineage.ts";
export * from "./ontology-actions.ts";
export * from "./ontology-api.ts";
export * from "./signing.ts";
export * from "./gateway.ts";
export * from "./pipeline.ts";
export * from "./privacy.ts";
export * from "./exchange.ts";
export * from "./s3.ts";
export * from "./postgres.ts";
export * from "./tenancy.ts";
export * from "./http.ts";
export * from "./adapters/cloud.ts";

import { defaultCatalog, type Catalog } from "./catalog.ts";
import { Gateway, type CredentialStore } from "./gateway.ts";
import { Lakehouse } from "./lakehouse.ts";
import { Ontology } from "./ontology.ts";
import { Pipeline } from "./pipeline.ts";
import { PolicyService, Pseudonymizer, type TenancyDirectory } from "./policy.ts";
import { createOntologyApi, type OntologyApi } from "./ontology-api.ts";
import type { ObjectStore } from "./storage.ts";

export interface PlatformOptions {
  store: ObjectStore;
  tenancy: TenancyDirectory;
  credentials: CredentialStore;
  /** HMAC key for subject pseudonyms. From a secret manager, never from source. */
  pseudonymSecret: string | Buffer;
  now?: () => number;
  /** Build the governed ontology API (schema, metrics, lineage, actions) over this platform. */
  ontologyApi?: boolean;
}

export interface Platform {
  lakehouse: Lakehouse;
  ontology: Ontology;
  catalog: Catalog;
  policy: PolicyService;
  pseudonymizer: Pseudonymizer;
  pipeline: Pipeline;
  gateway: Gateway;
  /** Present when `ontologyApi: true` was passed to createPlatform. */
  ontologyApi?: OntologyApi;
}

/** Wires gateway → raw zone → pipeline → ontology in one process. */
export function createPlatform(o: PlatformOptions): Platform {
  const lakehouse = new Lakehouse(o.store);
  const ontology = new Ontology();
  const catalog = defaultCatalog();
  const policy = new PolicyService(o.tenancy);
  const pseudonymizer = new Pseudonymizer(o.pseudonymSecret);
  const pipeline = new Pipeline(lakehouse, ontology, catalog);
  const gateway = new Gateway({
    credentials: o.credentials,
    policy,
    pseudonymizer,
    lakehouse,
    onAccepted: async (envs) => {
      await pipeline.process(envs);
    },
    ...(o.now ? { now: o.now } : {}),
  });
  const ontologyApi = o.ontologyApi ? createOntologyApi({ ontology, catalog }, o.now ? { clock: () => new Date(o.now!()) } : {}) : undefined;
  return { lakehouse, ontology, catalog, policy, pseudonymizer, pipeline, gateway, ...(ontologyApi ? { ontologyApi } : {}) };
}
