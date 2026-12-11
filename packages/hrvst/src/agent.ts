/**
 * The agent a service attaches for a product app.
 *
 * An agent is the product's own process with the service's collector credential: it may only use
 * the service's routes, and it reports which sources the product has running (the window flows).
 */
import { ROUTES, type AgentRoute } from "./guard.ts";
import type { SourceId } from "./source.ts";

export type { AgentRoute };

export interface AgentOptions {
  product: string;
  owner: string;
  key: string;
  flows: () => SourceId[];
  vitalsFile?: string;
}

export interface Agent {
  role: "agent";
  product: string;
  owner: string;
  /** The credential sent as `authorization: Bearer …`. */
  key: string;
  routes: AgentRoute[];
  /** Sources the product currently has open. */
  flows(): SourceId[];
  /** The vitals file this agent writes, when it has one. */
  file?: string;
}

export function createAgent(o: AgentOptions): Agent {
  return {
    role: "agent",
    product: o.product,
    owner: o.owner,
    key: o.key,
    routes: ROUTES.map((r) => ({ ...r, key: o.key })),
    flows: o.flows,
    ...(o.vitalsFile ? { file: o.vitalsFile } : {}),
  };
}

/** Watch a presence file: the agent is live while the file exists. */
export function watchPresence(file: string, owner: string): Agent {
  return createAgent({ product: "veil", owner, key: "", flows: () => [], vitalsFile: file });
}
