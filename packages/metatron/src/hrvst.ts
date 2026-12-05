/**
 * HRVST for METATRON.
 *
 * A forecast is a claim; the feature vector behind it is what makes the claim checkable later. This
 * records the vector, the target and the horizon against the forecast id, and scores what came back.
 * Confidence means how well the prediction matched, so the numbers are directly comparable between
 * models.
 */
import { metatronCollector, captureForecast, scoreAgainst } from "@infinitum/hrvst/metatron";
import type { GrantStore, Transport } from "@infinitum/hrvst";

export interface SignalTarget {
  owner: string;
  transport: Transport;
  consent: GrantStore;
  now?: () => Date;
}

export interface ForecastClaim {
  model: string;
  target: string;
  horizon: number;
  features: Record<string, number>;
  predicted: number;
}

/** Record one forecast claim. Returns the packet from HRVST so a caller can keep the id. */
export async function captureSignal(target: SignalTarget, claim: ForecastClaim) {
  const collector = metatronCollector({
    owner: target.owner,
    transport: target.transport,
    consent: target.consent,
    ...(target.now ? { now: target.now } : {}),
  });
  return captureForecast(collector, claim.model, claim.target, claim.horizon, claim.features);
}

/**
 * Score a stored claim against the value that arrived. A miss within one standard error of the
 * observation counts as a hit; past that the size of the error is what the score reports.
 */
export function grade(predicted: number, actual: number, tolerance: number): { hit: boolean; error: number } {
  if (!Number.isFinite(predicted) || !Number.isFinite(actual)) throw new Error("grade needs two finite numbers");
  const error = Math.abs(actual - predicted);
  return { hit: tolerance > 0 ? error <= tolerance : error === 0, error };
}

/** The summary a dashboard shows for a batch of graded claims. */
export function summary(grades: readonly { hit: boolean; error: number }[]): { n: number; hits: number; meanError: number } {
  if (grades.length === 0) return { n: 0, hits: 0, meanError: 0 };
  const hits = grades.filter((g) => g.hit).length;
  const meanError = grades.reduce((s, g) => s + g.error, 0) / grades.length;
  return { n: grades.length, hits, meanError: Math.round(meanError * 1000) / 1000 };
}

/** Turn HRVST's raw scored values into a summary. */
export function scoreBatch(values: readonly unknown[], target: string) {
  const scored = scoreAgainst(values, target);
  return { ...scored, hitRate: scored.scored ? Math.round((scored.hits / scored.scored) * 1000) / 1000 : 0 };
}
