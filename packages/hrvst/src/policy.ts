/**
 * HRVST capture policy per product: how often it may capture each source, which sources it owns, how
 * long it keeps them, how strictly it scores quality, and how hard a licence may be to get.
 *
 * `selfServe` is the single switch: `true` means HRVST gives the capability to the product without
 * the owner enabling it (the owner still consents to HRVST once); `false` means the owner enables the
 * product. The distinction is in `docs/HRVST.md`.
 */
import type { SourceId } from "./source.ts";
import type { QualityWeights } from "./quality.ts";

export interface CollectionPolicy {
  product: string;
  display: string;
  /** The product is a military edition; the platform gateway refuses it, HRVST still collects. */
  military: boolean;
  /** Capability is on without the owner enabling the product. */
  selfServe: boolean;
  sources: readonly SourceId[];
  /** Rate rule per source, milliseconds; `0` is event-driven. */
  rate: Partial<Record<SourceId, number>>;
  maxPerMinute: Partial<Record<SourceId, number>>;
  /** Payload fields per source beyond the source definition. */
  extraFields: Partial<Record<SourceId, readonly string[]>>;
  retentionDays: number;
  minQuality: number;
  weights: QualityWeights;
  /** `hard` needs a per-field opt-in, `standard` needs the product scope. */
  licence: "standard" | "hard";
}

export type PolicyInput = Omit<
  CollectionPolicy,
  "weights" | "minQuality" | "retentionDays" | "military" | "maxPerMinute" | "extraFields"
> & {
  weights?: Partial<QualityWeights>;
  minQuality?: number;
  retentionDays?: number;
  military?: boolean;
  maxPerMinute?: Partial<Record<SourceId, number>>;
  extraFields?: Partial<Record<SourceId, readonly string[]>>;
};

export const DEFAULT_MIN_QUALITY = 0.35;
export const DEFAULT_RETENTION_DAYS = 90;

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyError";
  }
}

export function policy(input: PolicyInput): CollectionPolicy {
  if (!input.product.trim()) throw new PolicyError("A policy needs a product.");
  if (!input.display.trim()) throw new PolicyError("A policy needs a display name.");
  if (input.sources.length === 0) throw new PolicyError(`${input.product} owns no sources.`);
  if (new Set(input.sources).size !== input.sources.length) throw new PolicyError(`${input.product} lists a source twice.`);
  const minQuality = input.minQuality ?? DEFAULT_MIN_QUALITY;
  if (minQuality < 0 || minQuality > 1) throw new PolicyError("minQuality must be within 0..1");
  const retentionDays = input.retentionDays ?? DEFAULT_RETENTION_DAYS;
  if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new PolicyError("retentionDays must be a positive integer");
  for (const s of input.sources) {
    const rate = input.rate[s];
    if (rate !== undefined && (!Number.isInteger(rate) || rate < 0)) throw new PolicyError(`rate for ${s} must be a non-negative integer`);
  }
  return {
    ...input,
    sources: [...input.sources],
    rate: { ...input.rate },
    maxPerMinute: { ...input.maxPerMinute },
    extraFields: { ...input.extraFields },
    minQuality,
    retentionDays,
    weights: { completeness: 0.5, freshness: 0.3, accuracy: 0.2, ...input.weights },
    military: input.military ?? false,
    selfServe: input.selfServe ?? false,
  };
}

/** Fields a packet may carry for this source: the source definition plus the product's extras. */
export function fieldsFor(p: CollectionPolicy, source: SourceId, defaultFields: readonly string[]): string[] {
  return [...defaultFields, ...(p.extraFields[source] ?? [])];
}

/** Default sources for a product: the ones its policy allows that are not paused. */
export function activeSources(p: CollectionPolicy, paused: readonly SourceId[] = []): SourceId[] {
  return p.sources.filter((s) => !paused.includes(s));
}
