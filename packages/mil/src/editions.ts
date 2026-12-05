/**
 * MIL edition registry (MIL-01).
 *
 * A MIL edition is the military variant of one product. There are nine: one per
 * hardware product in the catalog that is marked `hasMilEdition`, plus the two
 * wordmark-only editions (ÆTHER and #THRONE) that already exist in the brand
 * registry. The id, the wordmark id and the product are fixed here before any
 * product build starts; see docs/MIL.md.
 */
import type { MilProductId } from "./hardware.ts";

export type MilEditionId =
  | "daemon-mil"
  | "slug-mil"
  | "orbis-mil"
  | "pollen-mil"
  | "flower-mil"
  | "eon-mil"
  | "argus-mil"
  | "aether-mil"
  | "throne-mil";

/**
 * Every edition id, plus the two product ids used by the wordmark-only
 * editions. It is a superset of `MilProduct` because ÆTHER and #THRONE are not
 * hardware catalog products.
 */
export type MilProduct = MilProductId | "aether" | "throne";

export interface MilEdition {
  id: MilEditionId;
  /** The hardware catalog id, or the wordmark-only product id for ÆTHER/#THRONE. */
  product: MilProduct;
  domain: "air" | "land" | "base" | "wearable" | "sensor" | "comms" | "command";
  /** Wordmark registry id, equal to the edition id. */
  wordmarkId: string;
  /** One line: what this edition adds over the public product. */
  summary: string;
}

export const MIL_EDITIONS: Readonly<Record<MilEditionId, MilEdition>> = {
  "daemon-mil": {
    id: "daemon-mil",
    product: "DAEMON",
    domain: "air",
    wordmarkId: "daemon-mil",
    summary: "Adds airframe-level tasking and an approval gate on launch, waypoint and survey orders.",
  },
  "slug-mil": {
    id: "slug-mil",
    product: "SLUG",
    domain: "land",
    wordmarkId: "slug-mil",
    summary: "Adds patrol routes and an escort-hold mode, with approval on every drive order.",
  },
  "orbis-mil": {
    id: "orbis-mil",
    product: "ORBIS",
    domain: "air",
    wordmarkId: "orbis-mil",
    summary: "Adds interior mapping of unlit structures and an approval gate on launch.",
  },
  "pollen-mil": {
    id: "pollen-mil",
    product: "POLLEN",
    domain: "air",
    wordmarkId: "pollen-mil",
    summary: "Adds swarm tasking with formation recall and approval on swarm launch.",
  },
  "flower-mil": {
    id: "flower-mil",
    product: "Flower",
    domain: "base",
    wordmarkId: "flower-mil",
    summary: "Docks and services MIL platforms only, with an approval gate on firmware updates.",
  },
  "eon-mil": {
    id: "eon-mil",
    product: "E(O)N",
    domain: "wearable",
    wordmarkId: "eon-mil",
    summary: "Adds a key hierarchy, short SAS pairing and a wipe proof, with approval before a wipe.",
  },
  "argus-mil": {
    id: "argus-mil",
    product: ">_ARGUS",
    domain: "sensor",
    wordmarkId: "argus-mil",
    summary: "Gates the fused picture by classification and signs every piece of evidence.",
  },
  "aether-mil": {
    id: "aether-mil",
    product: "aether",
    domain: "comms",
    wordmarkId: "aether-mil",
    summary: "Mesh nodes that refuse to carry rewards and run the unchanged ÆTHER packet.",
  },
  "throne-mil": {
    id: "throne-mil",
    product: "throne",
    domain: "command",
    wordmarkId: "throne-mil",
    summary: "Approval seal for command material; the seal stays shut until a person approves.",
  },
};

const MIL_EDITION_IDS: readonly MilEditionId[] = Object.keys(MIL_EDITIONS) as MilEditionId[];

export function isMilEdition(v: string): v is MilEditionId {
  return (MIL_EDITION_IDS as readonly string[]).includes(v);
}

export function assertMilEdition(v: string): MilEditionId {
  if (!isMilEdition(v)) throw new Error(`not a MIL edition: ${v}`);
  return v;
}

/** The edition for a hardware product id. Throws for unknown and non-MIL products. */
export function milEditionForProduct(product: string): MilEdition {
  for (const edition of Object.values(MIL_EDITIONS)) {
    if (edition.product === product) return edition;
  }
  throw new Error(`no MIL edition for product: ${product}`);
}
