/**
 * ei·det·ic™ feeds HRVST the dossiers it builds. Its policy is `hard`: a licence needs the `license`
 * scope and the source scope itself, because identity intelligence is the part owners guard most.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const EIDETIC_SOURCES = ["mail_metadata", "app_activity", "location"] as const;

/** The ei·det·ic collector for one owner. */
export function eideticCollector(options: InWireOptions): Collector {
  return inWire("eidetic", options);
}

export interface Dossier {
  queryType: "mail" | "domain" | "handle";
  subjectKey: string;
  matches: number;
  /** Every ei·det·ic query is authorized use; the flag is carried so a caller can prove it. */
  authorized: boolean;
}

/** Record a dossier lookup, which is authorized use by construction. */
export function captureDossier(collector: Collector, dossier: Dossier) {
  return collector.collect({ source: "app_activity", feature: "dossier", action: dossier.queryType, subjectKey: dossier.subjectKey, matches: dossier.matches });
}

/** License a dossier's packet for someone else. */
export function licenseDossier(collector: Collector, packet: Parameters<Collector["licensePacket"]>[0], licensee: string) {
  return collector.licensePacket(packet, licensee, "CDAT-restricted-1y", ["research"]);
}
