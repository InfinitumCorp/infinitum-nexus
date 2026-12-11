/**
 * What HRVST can harvest, and how.
 *
 * A source is captured from a device, a browser or an account. It carries a payload shape that the
 * redactor (`redact.ts`) understands, a default sampling rate and a classification. Precise
 * location is always `restricted` and is masked unless the owner turns masking off.
 */

export type SourceId =
  | "location"
  | "browser_vitals"
  | "app_activity"
  | "mail_metadata"
  | "sensor"
  | "media"
  | "geofence"
  | "forecast_feature";

export type Capture = "device" | "browser" | "account";

export type DataClass = "public" | "standard" | "sensitive" | "restricted";

export interface SourceDef {
  id: SourceId;
  capture: Capture;
  /** One sentence, shown to the owner on the consent screen. */
  description: string;
  classification: DataClass;
  /** Milliseconds between pushed records when the source is sampled. `0` means event-driven. */
  rateMs: number;
  /** Payload keys this source may carry. Anything else is dropped before push. */
  fields: readonly string[];
  mediaType: string;
}

export const SOURCES: Readonly<Record<SourceId, SourceDef>> = Object.freeze({
  location: {
    id: "location",
    capture: "device",
    description: "Where the device is, coarse by default",
    classification: "restricted",
    rateMs: 15_000,
    fields: ["lat", "lon", "accuracyM", "geohash", "plus", "speedMps", "headingDeg", "originLat", "originLon"],
    mediaType: "application/geo+json",
  },
  browser_vitals: {
    id: "browser_vitals",
    capture: "browser",
    description: "Tab and memory pressure of the browser",
    classification: "standard",
    rateMs: 60_000,
    fields: ["tabCount", "visibleTabs", "heapMb", "heapLimitMb", "batteryPct", "charging", "connection", "rttMs"],
    mediaType: "application/json",
  },
  app_activity: {
    id: "app_activity",
    capture: "account",
    description: "Which features are used and for how long",
    classification: "standard",
    rateMs: 0,
    fields: ["feature", "action", "durationMs", "sessionId"],
    mediaType: "application/json",
  },
  mail_metadata: {
    id: "mail_metadata",
    capture: "account",
    description: "Envelope fields only: sender domain, recipients, size, subject length",
    classification: "standard",
    rateMs: 0,
    fields: ["direction", "senderDomain", "recipientCount", "sizeBytes", "subjectChars", "hasAttachment", "attachmentCount"],
    mediaType: "application/json",
  },
  sensor: {
    id: "sensor",
    capture: "device",
    description: "Ambient readings from the handset",
    classification: "sensitive",
    rateMs: 5_000,
    fields: ["kind", "value", "unit"],
    mediaType: "application/json",
  },
  media: {
    id: "media",
    capture: "device",
    description: "Camera and microphone captures, as facts rather than pixels",
    classification: "sensitive",
    rateMs: 0,
    fields: ["shot", "frames", "durationMs", "width", "height", "faces", "facesRedacted", "live"],
    mediaType: "application/vnd.hrvst.media-fact+json",
  },
  geofence: {
    id: "geofence",
    capture: "device",
    description: "Crossing a named zone",
    classification: "sensitive",
    rateMs: 0,
    fields: ["zone", "event"],
    mediaType: "application/json",
  },
  forecast_feature: {
    id: "forecast_feature",
    capture: "account",
    description: "The model-ready aggregates each observation predicts",
    classification: "standard",
    rateMs: 0,
    fields: ["features", "target", "horizon", "model"],
    mediaType: "application/json",
  },
});

export const SOURCE_IDS: readonly SourceId[] = Object.freeze(Object.keys(SOURCES) as SourceId[]);

export function isSourceId(value: string): value is SourceId {
  return Object.hasOwn(SOURCES, value);
}

export function sourceDef(id: string): SourceDef {
  if (!isSourceId(id)) throw new Error(`Unknown HRVST source: ${id}`);
  return SOURCES[id];
}

/** Sources that carry precise location and are masked unless explicitly unmasked. */
export function isLocating(source: SourceId): boolean {
  return source === "location" || source === "geofence";
}
