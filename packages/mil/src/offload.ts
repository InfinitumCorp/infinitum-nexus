/**
 * Offload to the public Data Exchange (MIL-08).
 *
 * docs/MIL.md: "`collectForProduct(productId, sample)` strips the `mil-` suffix
 * and runs the existing collector. If that collector yields an envelope for a
 * MIL edition, the Data Exchange would publish military-adjacent aggregates, so
 * the call throws instead of silently publishing one. `offload(product, sample)`
 * returns `{ delivered: false, reason }` for a MIL product and the collector
 * envelope otherwise."
 *
 * The public Data Exchange (`packages/data-exchange`) is not modified and has no
 * DynamoDB/DAO road back, so the "throws instead of publishing" guard becomes the
 * `delivered: false` result with the documented reason: callers check
 * `delivered` and keep the sample local.
 *
 * Collectors are pulled in by relative path on purpose. Importing the package by
 * name would drag its `@infinitum/firmament` chain into the module graph; this
 * package only needs the collector classes.
 */
import type { ProductId } from "@infinitum/data-exchange/types";
import type { ProductCollector, CollectorResult } from "@infinitum/data-exchange/collectors";

/** The collector surface `offload` drives: one `collect` call, sync or async. */
export type Collector = Pick<ProductCollector, "collect">;

export interface OffloadResult {
  delivered: boolean;
  reason?: string;
  /** The collector result when delivered. */
  envelope?: unknown;
}

/** Why a MIL product never goes public. */
export const MIL_OFFLOAD_REASON = "MIL products stay off the public Data Exchange (docs/MIL.md MIL-08)";

/** The seven MIL hardware products in lowercase — the keys of `MIL_SAMPLES`. */
export type MilProductId = "daemon" | "slug" | "orbis" | "pollen" | "flower" | "eon" | "argus";

export const ALL_MIL_PRODUCTS: readonly MilProductId[] = ["daemon", "slug", "orbis", "pollen", "flower", "eon", "argus"];

const MIL_PRODUCT_SUFFIX = "-mil";

/**
 * Software products in this repo that have a MIL edition beside the public one.
 * The bare id stays a public Data Exchange product. Only the `-mil` id is local.
 * ÆTHER is already covered by `MIL_PRODUCT_LIST`.
 */
export const SOFTWARE_MIL_PRODUCTS = ["spectre", "eidetic", "hrvst", "cumulus", "firmament"] as const;
export type SoftwareMilProduct = (typeof SOFTWARE_MIL_PRODUCTS)[number];

export function isSoftwareMilEdition(product: string): product is `${SoftwareMilProduct}-mil` {
  return SOFTWARE_MIL_PRODUCTS.some((id) => product === `${id}${MIL_PRODUCT_SUFFIX}`);
}

/**
 * Every MIL hardware product, bare and suffixed, plus the catalog spelling
 * "E(O)N" and the wordmark-only ÆTHER edition. `MIL_SAMPLES` is keyed by the
 * bare lowercase ids; `stripMilPrefix` takes the suffixed edition ids.
 */
const MIL_PRODUCT_LIST: readonly string[] = [
  ...ALL_MIL_PRODUCTS,
  ...ALL_MIL_PRODUCTS.map((p) => `${p}${MIL_PRODUCT_SUFFIX}`),
  "E(O)N",
  `E(O)N${MIL_PRODUCT_SUFFIX}`,
  "aether",
  `aether${MIL_PRODUCT_SUFFIX}`,
];

/**
 * The products with a collector in docs/MIL.md MIL-08's terms: those that would
 * publish if their MIL variant were let through. `eon` and `aether` are the two
 * MIL products that also exist as real public `ProductId`s; the hardware
 * products are absent from `ProductId` by design (docs/MIL.md "Do not touch"),
 * `veil` is the plain public control. `aether-mil` is listed so the suffixed
 * ÆTHER edition is not mistaken for an unknown id.
 */
const PUBLIC_PRODUCT_IDS: readonly string[] = [
  "eon",
  "aether",
  "aether-mil",
  "veil",
  "cumulus",
  "scalus",
  "spectre",
  "architect",
  "fabric",
  "metatron",
  "hrvst",
  "eidetic",
  "firm",
  "firmament",
  "tokens",
];

const has = (set: readonly string[], v: string): boolean => set.some((k) => k === v);

/** "daemon-mil" → "daemon"; also accepts the bare id. */
function stripSuffix(product: string): string {
  return product.endsWith(MIL_PRODUCT_SUFFIX) ? product.slice(0, -MIL_PRODUCT_SUFFIX.length) : product;
}

/** "daemon-mil" → "daemon"; "eon-mil" → "eon" (the catalog spells it "E(O)N"); "veil" is not an edition. */
export function stripMilPrefix(product: string): ProductId {
  const base = stripSuffix(product);
  if (base === product || (!has(MIL_PRODUCT_LIST, base) && !has(SOFTWARE_MIL_PRODUCTS, base))) throw new Error(`not a MIL edition: ${product}`);
  return base as ProductId;
}

/** True when the id, after stripping the suffix, is a real public exchange product. */
export function isPublicProduct(product: ProductId): boolean {
  return has(PUBLIC_PRODUCT_IDS, product);
}

/** `true` only for a suffixed MIL edition id ("eon-mil"), never for a bare public id. */
const isMilEditionId = (product: string): boolean => product.endsWith(MIL_PRODUCT_SUFFIX) && has(MIL_PRODUCT_LIST, product);

/**
 * Offload a sample for `product` owned by `cid`.
 *
 * Any MIL product, given either as the edition id ("eon-mil") or as the bare
 * product ("eon"), stays local: the collector is not called, even though `eon`
 * has a public collector. A public product without a collector throws, because
 * `delivered: true` must mean a collector actually produced an envelope.
 *
 * The sample rides in the collector's `opts`; the schema of each collector lives
 * in its `packageDataset` params, so this does not smuggle an incompatible shape in.
 */
export async function offload(product: string, cid: string, collector?: Collector, sample?: unknown): Promise<OffloadResult> {
  const edition = isMilEditionId(product) || isSoftwareMilEdition(product);
  const base: ProductId = edition ? stripMilPrefix(product) : (product as ProductId);
  const mil = edition || has(ALL_MIL_PRODUCTS, product);
  if (mil || !isPublicProduct(base)) return { delivered: false, reason: MIL_OFFLOAD_REASON };
  if (!collector) throw new Error(`no Data Exchange collector for ${product} (public id "${base}")`);
  const opts = sample && typeof sample === "object" ? (sample as Record<string, unknown>) : undefined;
  const envelope: CollectorResult = await collector.collect(cid, opts);
  return { delivered: true, envelope };
}

/**
 * One small plausible aggregate per MIL product. Field names follow the public
 * collector schemas in `packages/data-exchange/src/collectors.ts` (`eon`,
 * `aether`) and the catalog telemetry in `packages/hardware/src/catalog.ts`
 * (the rest have no collector to follow); `offload.test.ts` holds both to it.
 */
export const MIL_SAMPLES: Readonly<Record<MilProductId, Record<string, unknown>>> = {
  daemon: { lat: 47.3906, lon: 8.5164, batteryPct: 68, linkQuality: 0.9 },
  slug: { speedMs: 1.8, batteryPct: 54, obstacleM: 3.2, tiltDeg: 6 },
  orbis: { batteryPct: 61, impactCount: 2, x: 4.5, z: 1.2 },
  pollen: { activeUnits: 11, coveragePct: 42, minBatteryPct: 37 },
  flower: { dockedUnits: 5, powerW: 21, tempC: 27 },
  eon: { sessionCount: 9, avgDuration: 26 },
  argus: { sensorsOnline: 7, confirmedTracks: 3, scanRateHz: 4 },
};
