/**
 * Quality. Quantity is not quality: a packet earns its place by being complete, fresh and accurate.
 *
 * The three parts are weighted by the product's policy. A payload over its field budget is penalised
 * instead of truncated, so a chatty adapter shows up as a low score.
 */
import type { SourceDef } from "./source.ts";

export interface QualityWeights {
  completeness: number;
  freshness: number;
  accuracy: number;
}

export const DEFAULT_WEIGHTS: Readonly<QualityWeights> = Object.freeze({ completeness: 0.5, freshness: 0.3, accuracy: 0.2 });

/** Full completeness at this many declared fields. */
export const FULL_COMPLETENESS_FIELDS = 6;
/** Freshness halves every this many milliseconds. */
export const FRESHNESS_HALF_LIFE_MS = 5 * 60_000;

export interface QualityInput {
  payload: Readonly<Record<string, unknown>>;
  source: SourceDef;
  observedAt: Date;
  now: Date;
  accuracyM?: number;
}

export interface Quality {
  completeness: number;
  freshness: number;
  accuracy: number;
  score: number;
}

export interface QualityReport extends Quality {
  source: string;
  problems: string[];
}

const ratio = (a: number, b: number) => (b <= 0 ? 0 : a / b);
const round3 = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;

export function weightsFor(weights: Partial<QualityWeights> = {}): QualityWeights {
  const w = { ...DEFAULT_WEIGHTS, ...weights };
  const total = w.completeness + w.freshness + w.accuracy;
  if (total <= 0) throw new Error("quality weights must add up to more than zero");
  return { completeness: w.completeness / total, freshness: w.freshness / total, accuracy: w.accuracy / total };
}

export function scoreQuality(input: QualityInput, weights: Partial<QualityWeights> = {}): Quality {
  const w = weightsFor(weights);
  const declared = input.source.fields.filter((f) => input.payload[f] !== undefined && input.payload[f] !== null).length;
  const completeness = round3(ratio(declared, Math.min(FULL_COMPLETENESS_FIELDS, input.source.fields.length)));
  const age = Math.max(0, input.now.getTime() - input.observedAt.getTime());
  const freshness = round3(2 ** (-age / FRESHNESS_HALF_LIFE_MS));
  const accuracy =
    input.accuracyM === undefined ? 1 : round3(1 / (1 + Math.max(0, input.accuracyM) / 100));
  const score = round3(completeness * w.completeness + freshness * w.freshness + accuracy * w.accuracy);
  return { completeness, freshness, accuracy, score };
}

/** The same score, field by field, for the owner to inspect. */
export function qualityReport(input: QualityInput, weights: Partial<QualityWeights> = {}): QualityReport {
  const q = scoreQuality(input, weights);
  const problems: string[] = [];
  if (q.completeness < 0.5) problems.push(`only ${input.source.fields.filter((f) => input.payload[f] != null).length} of ${input.source.fields.length} fields present`);
  if (q.freshness < 0.5) problems.push("observation is old");
  if (q.accuracy < 0.5) problems.push("position is coarse");
  return { ...q, source: input.source.id, problems };
}
