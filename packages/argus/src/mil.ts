/**
 * >_ARGUS MIL picture (MIL-05).
 * The military edition keeps the civil fusion pipeline untouched and adds
 * three things on top of it: every entry carries a classification, the
 * picture can be redacted to a release level, and a picture can be signed as
 * evidence. Only MIL-capable sensors feed a MIL picture.
 *
 * Rules kept here: a higher rank releases a lower one, external tracks need
 * `RESTRICTED` or above to enter the unit enclave, and the evidence hash
 * covers the release classification so a `CONFIDENTIAL` and an `UNCLASS`
 * release of the same picture are different documents.
 */
import { createHash } from "node:crypto";
import {
  DEFAULT_CONFIG,
  FusionEngine,
  type Detection,
  type FusionConfig,
  type PictureEntry,
  type Sensor,
} from "./fusion.ts";

export type Classification = "UNCLASS" | "RESTRICTED" | "CONFIDENTIAL";

/** Higher rank releases lower ranks. */
export const CLASSIFICATION_RANK: Readonly<Record<Classification, number>> = {
  UNCLASS: 0,
  RESTRICTED: 1,
  CONFIDENTIAL: 2,
};

/** The suffix a sensor id must end with to feed a MIL picture. */
export const MIL_SENSOR_SUFFIX = "-mil";

const ORIGIN_FLOOR: Readonly<Record<"unit" | "external", Classification>> = {
  unit: "UNCLASS",
  external: "RESTRICTED",
};

const rankOf = (c: Classification | undefined): number => CLASSIFICATION_RANK[c ?? "UNCLASS"];

/** Entries of `picture` released at `at`: their own rank must be <= the rank of `at`. */
export function redactFor(picture: readonly PictureEntry[], at: Classification): PictureEntry[] {
  const floor = CLASSIFICATION_RANK[at];
  return picture.filter((e) => rankOf(e.classification) <= floor);
}

/**
 * Per-classification shape of a MIL picture run. Every classification is
 * present, so a caller can read a count without a fallback.
 */
export function emptyStats(): Record<Classification, number> {
  return { UNCLASS: 0, RESTRICTED: 0, CONFIDENTIAL: 0 };
}

export interface MilPictureEvidence {
  edition: "argus-mil";
  classification: Classification;
  count: number;
  takenAt: string;
  sha256: string;
}

/**
 * Signed evidence for releasing `picture` at `classification`. The hashed
 * document is the edition, the classification, the count, `takenAt` and the
 * released entries, so two releases of the same picture at different
 * classifications never share a hash.
 */
export function toMilEvidence(
  picture: readonly PictureEntry[],
  classification: Classification,
  takenAt: string = new Date().toISOString(),
): MilPictureEvidence {
  const released = redactFor(picture, classification);
  const body = {
    edition: "argus-mil",
    classification,
    count: released.length,
    takenAt,
    picture: released,
  };
  const sha256 = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  return { edition: "argus-mil", classification, count: released.length, takenAt, sha256 };
}

export type MilOrigin = "unit" | "external";

/** A track offered to the unit enclave, carrying the provenance it arrived with. */
export interface PlantHeld {
  classification?: Classification;
}

/**
 * Enclave gate. A `unit` track is always admitted (an `UNCLASS` one only
 * releases at `UNCLASS`); an `external` track is admitted only from
 * `RESTRICTED` up, so `UNCLASS` external tracks are refused with a reason.
 */
export function admitTrack(entry: PlantHeld, origin: MilOrigin): { admitted: boolean; reason?: string } {
  const c: Classification = entry.classification ?? "UNCLASS";
  const floor = ORIGIN_FLOOR[origin];
  if (rankOf(c) < CLASSIFICATION_RANK[floor]) {
    return {
      admitted: false,
      reason: `${origin} track at ${c} needs ${floor} or above for the unit enclave`,
    };
  }
  return { admitted: true };
}

/**
 * A MIL picture run. Owns one fusion engine, stamps a classification onto
 * every entry an ingest produced, and counts what it produced per
 * classification.
 */
export class MilPicture {
  readonly sensor: Sensor;
  readonly config: FusionConfig;
  private readonly engine: FusionEngine;
  private readonly counts: Record<Classification, number> = emptyStats();

  constructor(sensor: Sensor, config: Partial<FusionConfig> = {}) {
    if (!sensor.id.endsWith(MIL_SENSOR_SUFFIX)) {
      throw new Error(`sensor ${sensor.id} is not MIL-capable`);
    }
    this.sensor = sensor;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.engine = new FusionEngine([sensor], this.config);
  }

  /** Run one civil fusion scan and stamp `classification` on what it produced. */
  ingest(sensor: Sensor, detections: readonly Detection[], classification: Classification): void {
    if (!this.engine.hasSensor(sensor.id)) {
      throw new Error(`sensor ${sensor.id} is not part of picture ${this.sensor.id}`);
    }
    const before = new Set(this.engine.picture({ includeTentative: true }).map((e) => e.id));
    this.engine.ingest([...detections]);
    for (const e of this.engine.picture({ includeTentative: true })) {
      if (before.has(e.id)) continue;
      this.engine.classify(e.id, classification);
      this.counts[classification]++;
    }
  }

  /** The whole picture, already filtered to its own sensor. */
  picture(): PictureEntry[] {
    return this.engine.picture().filter((e) => e.sensors.includes(this.sensor.id));
  }

  /** The picture released at `at`. */
  redacted(at: Classification): PictureEntry[] {
    return redactFor(this.picture(), at);
  }

  /** Sensors that can feed this picture: the owned one, then any enrolled sensor. */
  sensors(): Sensor[] {
    return [this.sensor, ...this.engine.enrolled().filter((s) => s.id !== this.sensor.id)];
  }

  /** Entries produced so far, per classification. */
  stats(): Record<Classification, number> {
    return { ...this.counts };
  }
}
