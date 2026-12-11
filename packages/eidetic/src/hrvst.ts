/**
 * HRVST for ei·det·ic.
 *
 * Every dossier that returns something is handed to HRVST for the requesting person: the caller gets
 * the resolution, the owner keeps the record. `dispatch` is what `Eidetic` calls from its `dispense`
 * hook, so the resolver stays free of transport details.
 */
import { eideticCollector, captureDossier } from "@infinitum/hrvst/eidetic";
import type { Transport, GrantStore } from "@infinitum/hrvst";
import type { Resolution } from "./resolver.ts";

export interface DispenseTarget {
  owner: string;
  /** A transport for the packets: the HRVST service over HTTP, or an in-process sink. */
  transport: Transport;
  /** The owner's HRVST grants. */
  consent: GrantStore;
  now?: () => Date;
}

/**
 * Record a dossier through HRVST. Only metadata crosses: the query type, how many attributes matched
 * and that the source use was authorized. The pseudonymous subject key is the only link.
 */
export async function dispatch(target: DispenseTarget, resolution: Resolution): Promise<void> {
  const collector = eideticCollector({
    owner: target.owner,
    transport: target.transport,
    consent: target.consent,
    ...(target.now ? { now: target.now } : {}),
  });
  const queryType = resolution.kind === "mail" ? "mail" : resolution.kind === "domain" ? "domain" : "handle";
  await captureDossier(collector, {
    queryType,
    subjectKey: resolution.subject,
    matches: Object.keys(resolution.attributes).length,
    authorized: resolution.authorized,
  });
}

/** The `dispense` hook for `new Eidetic({ dispense })`. */
export function hrvstDispenser(target: DispenseTarget): (resolution: Resolution) => Promise<void> {
  return (resolution) => dispatch(target, resolution);
}
