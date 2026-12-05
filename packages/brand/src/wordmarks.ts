/**
 * Product wordmarks, exactly as shown at https://infinitum-corporation.vercel.app/#products.
 * Product logos are these text marks. Do not rename them or drop a symbol.
 * `mark` is the name without ™; renderers add the raised ™.
 */

export type ProductId =
  | "argus" | "architect" | "cndctr" | "scalvs" | "flower" | "nemesis" | "orbis" | "pollen"
  | "eidetic" | "hrvst" | "metatron" | "spectre" | "odin" | "aether" | "aether-mil"
  | "eon" | "eon-mil" | "fabric" | "veil" | "firm" | "firm-wallet" | "firmament"
  | "cumulus-cloud" | "cumulus-id" | "throne" | "throne-mil" | "daemon" | "daemon-mil"
  | "slug" | "slug-mil" | "orbis-mil" | "pollen-mil" | "flower-mil" | "argus-mil";

export interface Wordmark {
  id: ProductId;
  /** Plain name for alt text, slugs and speech. */
  name: string;
  /** The text logo without the ™. */
  mark: string;
  /** Text after the ™, for editions (e.g. "MIL"). */
  edition?: string;
}

export const WORDMARKS: readonly Wordmark[] = [
  { id: "argus", name: "Argus", mark: ">_ARGUS" },
  { id: "argus-mil", name: "Argus MIL", mark: ">_ARGUS", edition: "MIL" },
  { id: "architect", name: "Architect", mark: ":\\ARCHITECT\\" },
  { id: "cndctr", name: "Conductor", mark: "/CNDCTR/" },
  { id: "scalvs", name: "Scalvs", mark: "SCALVS.ai" },
  { id: "flower", name: "Flower", mark: "Flower" },
  { id: "flower-mil", name: "Flower MIL", mark: "Flower", edition: "MIL" },
  { id: "nemesis", name: "Nemesis", mark: "NEMESIS" },
  { id: "orbis", name: "Orbis", mark: "ORBIS" },
  { id: "orbis-mil", name: "Orbis MIL", mark: "ORBIS", edition: "MIL" },
  { id: "pollen", name: "Pollen", mark: "POLLEN" },
  { id: "pollen-mil", name: "Pollen MIL", mark: "POLLEN", edition: "MIL" },
  { id: "eidetic", name: "Eidetic", mark: "ei·det·ic" },
  { id: "hrvst", name: "Harvest", mark: "[HRVST]" },
  { id: "metatron", name: "Metatron", mark: "METATRON¹⁰⁰" },
  { id: "spectre", name: "Spectre", mark: "+SPCTR" },
  { id: "odin", name: "Odin", mark: "ODIN°" },
  { id: "aether", name: "Aether", mark: "ÆTHER" },
  { id: "aether-mil", name: "Aether MIL", mark: "ÆTHER", edition: "MIL" },
  { id: "eon", name: "Eon", mark: "E(O)N" },
  { id: "eon-mil", name: "Eon MIL", mark: "E(O)N", edition: "MIL" },
  { id: "fabric", name: "Fabric", mark: "FABRIC" },
  { id: "veil", name: "Veil", mark: "VEIL</>" },
  { id: "firm", name: "Firm", mark: "FIRM" },
  { id: "firm-wallet", name: "Firm Wallet", mark: "FIRM Wallet" },
  { id: "firmament", name: "Firmament Network", mark: "Firmament Network" },
  { id: "cumulus-cloud", name: "Cumulus Cloud", mark: "Cumulus://Cloud" },
  { id: "cumulus-id", name: "Cumulus ID", mark: "Cumulus://ID" },
  { id: "throne", name: "Throne", mark: "#THRONE" },
  { id: "throne-mil", name: "Throne MIL", mark: "#THRONE", edition: "MIL" },
  { id: "daemon", name: "Daemon", mark: "DAEMON" },
  { id: "daemon-mil", name: "Daemon MIL", mark: "DAEMON", edition: "MIL" },
  { id: "slug", name: "Slug", mark: "SLUG" },
  { id: "slug-mil", name: "Slug MIL", mark: "SLUG", edition: "MIL" },
];

/** The ids of the nine MIL editions. */
export type MilWordmarkId =
  | "daemon-mil" | "slug-mil" | "orbis-mil" | "pollen-mil" | "flower-mil"
  | "eon-mil" | "argus-mil" | "aether-mil" | "throne-mil";

const MIL_IDS: readonly MilWordmarkId[] = [
  "daemon-mil", "slug-mil", "orbis-mil", "pollen-mil", "flower-mil",
  "eon-mil", "argus-mil", "aether-mil", "throne-mil",
];

const milIds = new Set<string>(MIL_IDS);

export function isMilWordmark(id: ProductId): id is MilWordmarkId {
  return milIds.has(id);
}

/** The public product id of a MIL edition, e.g. "argus-mil" → "argus". */
export type MilProductPublicId = "argus" | "flower" | "orbis" | "pollen" | "eon"
  | "aether" | "throne" | "daemon" | "slug";

/** The nine MIL wordmarks, each the public mark followed by "MIL". */
export const MIL_WORDMARKS: readonly Wordmark[] = MIL_IDS.map(
  (id) => WORDMARKS.find((w) => w.id === id) as Wordmark,
);

const byId = new Map(WORDMARKS.map((w) => [w.id, w]));

export function wordmark(id: ProductId): Wordmark {
  const w = byId.get(id);
  if (!w) throw new Error(`Unknown product: ${id}`);
  return w;
}

/** Plain text with the ™ character, for titles, READMEs, metadata. */
export function wordmarkText(id: ProductId): string {
  const w = wordmark(id);
  return `${w.mark}™${w.edition ? ` ${w.edition}` : ""}`;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** HTML with the raised ™, styled by brand.css (`sup.tm`). */
export function wordmarkHtml(id: ProductId): string {
  const w = wordmark(id);
  const edition = w.edition ? ` ${escapeHtml(w.edition)}` : "";
  return `${escapeHtml(w.mark)}<sup class="tm">™</sup>${edition}`;
}
