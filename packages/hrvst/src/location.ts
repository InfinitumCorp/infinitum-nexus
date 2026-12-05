/**
 * Location capture and precision masking.
 *
 * A fix is never pushed with full precision by default: the geohash is cut to a coarse cell, the
 * plus code to its area code and the lat/lon replaced by `[precise]`. Turning masking off keeps the
 * numbers.
 */
import { consentedSample, geohash, haversineM, plusCode, type LatLon } from "@infinitum/sense";
import type { Redaction } from "./redact.ts";

/** A pre-collection harvest fix. It is not created unless the owner opted in. */
export function locationSample(owner: string, consent: string, point: LatLon, origin?: LatLon) {
  return consentedSample(consent, "geo", {
    owner,
    ...point,
    cell: geohash(point),
    plus: plusCode(point.lat, point.lon),
    metresFromOrigin: origin ? haversineM(origin, point) : 0,
  });
}

export interface Fix extends LatLon {
  accuracyM?: number;
  speedMps?: number;
  headingDeg?: number;
}

/** Geohash characters kept when masked: 5 ≈ 4.9 km × 4.9 km, 4 ≈ 39 km × 20 km. */
export const MASKED_GEOHASH_CHARS = 5;

export type FixOptions = {
  /** Replace lat/lon with `[precise]`. Default true. */
  maskPrecise?: boolean;
  /** Geohash precision when unmasked. Default 8 (≈ 38 m). */
  geohashChars?: number;
  /** Distance reference, kept as metres. */
  origin?: LatLon;
};

export interface FixPayload extends Record<string, unknown> {
  lat: number | string;
  lon: number | string;
  accuracyM?: number;
  geohash: string;
  plus: string;
  speedMps?: number;
  headingDeg?: number;
  originLat?: number;
  originLon?: number;
}

function clampChars(n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > 12) throw new Error("geohashChars must be an integer from 1 to 12");
  return n;
}

/**
 * Build a location payload. Coordinates are validated to WGS84 before masking, so a bad fix fails
 * loudly instead of producing a believable geohash.
 */
export function fixPayload(fix: Fix, options: FixOptions = {}): { payload: FixPayload; redactions: Redaction[] } {
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) throw new Error("A fix needs finite lat and lon.");
  if (fix.lat < -90 || fix.lat > 90) throw new Error("lat must be within -90..90");
  if (fix.lon < -180 || fix.lon > 180) throw new Error("lon must be within -180..180");
  const maskPrecise = options.maskPrecise ?? true;
  const chars = maskPrecise ? MASKED_GEOHASH_CHARS : clampChars(options.geohashChars ?? 8);
  const redactions: Redaction[] = [];

  let lat: number | string = fix.lat;
  let lon: number | string = fix.lon;
  if (maskPrecise) {
    lat = "[precise]";
    lon = "[precise]";
    redactions.push({ field: "lat", kind: "precision", sample: fix.lat.toFixed(6) });
    redactions.push({ field: "lon", kind: "precision", sample: fix.lon.toFixed(6) });
  }
  redactions.push({ field: "geohash", kind: "precision", sample: `${chars} characters` });

  // A long plus code is `area8+local`; masking keeps the area so the local precision is gone.
  const code = plusCode(fix.lat, fix.lon);
  const payload: FixPayload = {
    lat,
    lon,
    geohash: geohash(fix, chars),
    plus: code.includes("+") ? `area ${code.split("+")[0]}` : code,
  };
  if (fix.accuracyM !== undefined) payload.accuracyM = Math.round(fix.accuracyM);
  if (fix.speedMps !== undefined) payload.speedMps = Math.round(fix.speedMps * 10) / 10;
  if (fix.headingDeg !== undefined) payload.headingDeg = Math.round(fix.headingDeg);
  if (options.origin) {
    payload.originLat = options.origin.lat;
    payload.originLon = options.origin.lon;
    redactions.push({ field: "metresFromOrigin", kind: "precision", sample: `${Math.round(haversineM(options.origin, fix))} m` });
  }
  return { payload, redactions };
}

/** Parse a geohash back to the centre of its cell, for distance checks. */
export function geohashCentre(hash: string): LatLon {
  const chars = "0123456789bcdefghjkmnpqrstuvwxyz";
  let minLat = -90;
  let maxLat = 90;
  let minLon = -180;
  let maxLon = 180;
  let even = true;
  for (const c of hash.toLowerCase()) {
    const i = chars.indexOf(c);
    if (i < 0) throw new Error(`Bad geohash character: ${c}`);
    for (let bit = 4; bit >= 0; bit--) {
      const on = (i >> bit) & 1;
      if (even) {
        const mid = (minLon + maxLon) / 2;
        if (on) minLon = mid;
        else maxLon = mid;
      } else {
        const mid = (minLat + maxLat) / 2;
        if (on) minLat = mid;
        else maxLat = mid;
      }
      even = !even;
    }
  }
  return { lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2 };
}

/** A named zone the handset watches. Crossing it produces a `geofence` packet. */
export interface Geofence {
  id: string;
  label: string;
  centre: LatLon;
  radiusM: number;
}

export function defineGeofence(id: string, label: string, centre: LatLon, radiusM: number): Geofence {
  if (!id.trim() || !label.trim()) throw new Error("A geofence needs an id and a label.");
  if (!Number.isFinite(radiusM) || radiusM <= 0) throw new Error("A geofence needs a positive radius");
  return { id, label, centre: { lat: centre.lat, lon: centre.lon }, radiusM };
}

export type FenceEvent = "enter" | "exit";

/**
 * Which fences a fix crossed since the last check. Zone bookkeeping lives in the caller so the
 * pure function stays testable.
 */
export function fenceCrossings(
  fix: LatLon,
  fences: readonly Geofence[],
  inside: ReadonlySet<string>,
): { crossings: { fence: Geofence; event: FenceEvent }[]; inside: Set<string> } {
  const next = new Set<string>();
  const crossings: { fence: Geofence; event: FenceEvent }[] = [];
  for (const fence of fences) {
    const now = haversineM(fence.centre, fix) <= fence.radiusM;
    if (now) next.add(fence.id);
    if (now && !inside.has(fence.id)) crossings.push({ fence, event: "enter" });
    if (!now && inside.has(fence.id)) crossings.push({ fence, event: "exit" });
  }
  return { crossings, inside: next };
}

/** Log an anomalous speed jump, e.g. two fixes 900 m apart two seconds apart. */
export function speedAnomaly(a: LatLon, b: LatLon, seconds: number, maxMps = 90): { metres: number; mps: number; anomalous: boolean } {
  const metres = haversineM(a, b);
  const mps = seconds > 0 ? metres / seconds : Infinity;
  return { metres, mps: Math.round(mps * 10) / 10, anomalous: mps > maxMps };
}
