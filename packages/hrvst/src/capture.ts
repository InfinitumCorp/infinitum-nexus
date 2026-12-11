/**
 * Turning a capture into a packet.
 *
 * The order is fixed here so no caller can reorder it: restrict fields → redact → mask precision →
 * score → cap uses → expire. Anything the redactor or the masker removed is a redaction, and a
 * `restricted` source is masked unless the owner turned masking off.
 */
import { redactPayload, restrictFields, type Redaction } from "./redact.ts";
import { scoreQuality } from "./quality.ts";
import type { SourceDef } from "./source.ts";
import { isLocating } from "./source.ts";
import type { Use } from "./licence.ts";
import type { ConsentScope } from "./consent.ts";
import { newPacketId, type HarvestPacket } from "./packet.ts";

export type CaptureInput = Readonly<Record<string, unknown>>;

export interface CaptureContext {
  owner: string;
  product: string;
  source: SourceDef;
  fields: readonly string[];
  weights: Partial<import("./quality.ts").QualityWeights>;
  maskPrecise: boolean;
  consentId: string;
  consentScopes: readonly import("./consent.ts").ConsentScope[];
  permittedUses: readonly Use[];
  retentionDays: number;
  pointerAgeMs: number;
  now: Date;
  device?: string;
  appVersion?: string;
  id?: string;
}

/** Uses a licence may take: what the owner granted minus the product's exclusions. */
export function usableUses(consentScopes: readonly string[], permitted: readonly Use[] = ["public_stats", "commercial_model", "research", "synthetic_training"]): Use[] {
  // A use belongs to a licence scope: stats ride on `capture`, the commercial and model uses on
  // `license`, synthetic training on `train`.
  const scopeFor = {
    public_stats: "capture",
    commercial_model: "license",
    research: "license",
    synthetic_training: "train",
  } satisfies Record<Use, ConsentScope>;
  // Array#includes on the consent scopes, never on the uses: the use list starts before the
  // scopes array.
  return permitted.filter((u) => consentScopes.includes(scopeFor[u]));
}
/** Category metadata uses survive a consent that has not granted `license`. */
export const META_USES: readonly Use[] = ["public_stats"];

export function capture(input: CaptureInput, ctx: CaptureContext): HarvestPacket {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("A capture must be an object");
  // `source` and `observedAt` are routing keys the hub already consumed; they are not payload.
  const { source: _source, observedAt: _observedAt, ...fieldsIn } = input as Record<string, unknown>;
  const restricted = restrictFields(fieldsIn, ctx.fields);
  const redacted = redactPayload(restricted.payload);
  const redactions: Redaction[] = [...restricted.redactions, ...redacted.redactions];

  const payload = redacted.payload;
  if (isLocating(ctx.source.id) && ctx.maskPrecise) {
    if (payload.lat !== undefined && payload.lat !== null) {
      redactions.push({ field: "lat", kind: "precision", sample: String(payload.lat).slice(0, 12) });
      payload.lat = "[precise]";
    }
    if (payload.lon !== undefined && payload.lon !== null) {
      redactions.push({ field: "lon", kind: "precision", sample: String(payload.lon).slice(0, 12) });
      payload.lon = "[precise]";
    }
    const hash = payload.geohash;
    if (typeof hash === "string" && hash.length > 5) {
      payload.geohash = hash.slice(0, 5);
      redactions.push({ field: "geohash", kind: "precision", sample: `truncated from ${hash.length} to 5` });
    }
    if (typeof payload.plus === "string" && payload.plus.includes("+")) {
      payload.plus = `area ${payload.plus.split("+")[0]}`;
    }
    if (payload.accuracyM !== undefined) redactions.push({ field: "accuracyM", kind: "precision", sample: "metres" });
  }

  const observedAt = new Date(ctx.now.getTime() - ctx.pointerAgeMs);
  if (Number.isNaN(observedAt.getTime())) throw new Error("observedAt must be a valid clock time");
  const accuracyM = typeof payload.accuracyM === "number" ? payload.accuracyM : undefined;
  const q = scoreQuality({ payload, source: ctx.source, observedAt, now: ctx.now, accuracyM }, ctx.weights);

  return {
    id: ctx.id ?? newPacketId(),
    owner: ctx.owner,
    product: ctx.product,
    source: ctx.source.id,
    payload,
    mediaType: ctx.source.mediaType,
    byteSize: Buffer.byteLength(JSON.stringify(payload)),
    redactions,
    consentId: ctx.consentId,
    consentScopes: [...ctx.consentScopes],
    quality: q.score,
    permittedUses: usableUses(ctx.consentScopes, ctx.permittedUses),
    observedAt: observedAt.toISOString(),
    expiresAt: new Date(ctx.now.getTime() + ctx.retentionDays * 86_400_000).toISOString(),
    ...(ctx.device ? { device: ctx.device } : {}),
    ...(ctx.appVersion ? { appVersion: ctx.appVersion } : {}),
    state: "captured",
  };
}
