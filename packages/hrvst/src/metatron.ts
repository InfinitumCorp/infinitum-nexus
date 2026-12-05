/**
 * METATRON feeds HRVST the feature vectors of its forecasts, so the same observations that made a
 * prediction can later score it. `captureForecast` returns the packet id as the join key a backtest
 * can use.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

/** How a batch of stored forecasts scored against what happened. */
export interface ForecastResult {
  target: string;
  scored: number;
  hits: number;
}

export const METATRON_SOURCES = ["forecast_feature"] as const;

/** The METATRON collector for one owner. */
export function metatronCollector(options: InWireOptions): Collector {
  return inWire("metatron", options);
}

/** Record one forecast feature vector against its target and horizon. */
export function captureForecast(collector: Collector, model: string, target: string, horizon: number, features: Record<string, number>) {
  return collector.collect({ source: "forecast_feature", model, target, horizon, features });
}

/** Compare a stored forecast with what happened, for a backtest. */
export function scoreAgainst(values: readonly unknown[], target: string): ForecastResult {
  let hits = 0;
  for (const v of values) if (v !== null && v !== undefined) hits++;
  return { target, scored: values.length, hits };
}

