/**
 * Device sensor capture. Readings are normalised per kind, with the range checked before push so a
 * stuck or faulted sensor shows up as a quality problem instead of plausible data.
 */
export type SensorKind = "lux" | "hpa" | "db" | "motion" | "celsius";

export interface SensorRange {
  min: number;
  max: number;
  unit: string;
  /** Resolution of the least significant digit. */
  step: number;
}

export const SENSOR_RANGES: Readonly<Record<SensorKind, SensorRange>> = Object.freeze({
  lux: { min: 0, max: 150_000, unit: "lx", step: 1 },
  hpa: { min: 300, max: 1_100, unit: "hPa", step: 0.1 },
  db: { min: 0, max: 160, unit: "dB", step: 0.1 },
  motion: { min: 0, max: 20, unit: "g", step: 0.001 },
  celsius: { min: -40, max: 85, unit: "C", step: 0.1 },
});

export interface Reading {
  kind: SensorKind;
  value: number;
  unit: string;
}

export function isSensorKind(value: string): value is SensorKind {
  return Object.hasOwn(SENSOR_RANGES, value);
}

/** Validate and round a raw reading to its sensor's resolution. */
export function reading(kind: SensorKind, raw: number): Reading {
  const range = SENSOR_RANGES[kind];
  if (!Number.isFinite(raw)) throw new Error(`A ${kind} reading needs a finite value`);
  if (raw < range.min || raw > range.max) throw new Error(`${kind} must be within ${range.min}..${range.max} ${range.unit}`);
  const decimals = range.step >= 1 ? 0 : String(range.step).split(".")[1]?.length ?? 0;
  return { kind, value: Number(raw.toFixed(decimals)), unit: range.unit };
}

/** True when a series repeats exactly for several samples, a classic stuck sensor. */
export function isStuck(values: readonly number[], repeats = 5): boolean {
  if (values.length < repeats) return false;
  const last = values[values.length - 1];
  for (let i = values.length - repeats; i < values.length; i++) if (values[i] !== last) return false;
  return true;
}

/** Loudness in dB from an RMS amplitude where full scale is 1.0. */
export function rmsToDb(rms: number): number {
  if (!Number.isFinite(rms) || rms < 0) throw new Error("rms must be a finite, non-negative number");
  if (rms === 0) return 0;
  return Math.max(-100, 20 * Math.log10(rms));
}

/** Summary of a burst of samples, for sources that would otherwise flood the queue. */
export function summarise(values: readonly number[]): { n: number; mean: number; min: number; max: number } {
  if (values.length === 0) throw new Error("nothing to summarise");
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return { n: values.length, mean: sum / values.length, min, max };
}

/** Windowed samples: index → kind. Kept tiny; real device work happens in the app. */
export class SensorWindow {
  private readonly buffers = new Map<SensorKind, number[]>();

  push(kind: SensorKind, raw: number): Reading {
    const r = reading(kind, raw);
    const list = this.buffers.get(kind) ?? [];
    list.push(r.value);
    if (list.length > 64) list.shift();
    this.buffers.set(kind, list);
    return r;
  }

  values(kind: SensorKind): readonly number[] {
    return this.buffers.get(kind) ?? [];
  }

  stuck(kind: SensorKind, repeats = 5): boolean {
    return isStuck(this.values(kind), repeats);
  }
}
