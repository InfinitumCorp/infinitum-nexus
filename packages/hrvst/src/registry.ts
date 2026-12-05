/**
 * The product registry. Who feeds HRVST, from which sources, at what rate.
 *
 * Military editions keep the same shape but are `military: true`, so callers can exclude them from
 * the platform gateway and from public Exchange listings.
 */
import { policy, type CollectionPolicy, type PolicyInput } from "./policy.ts";

const base = (input: Omit<PolicyInput, "military"> & { military?: boolean }): PolicyInput => ({
  ...input,
  military: input.military ?? false,
});

/** Every product, keyed by product id. Frozen in spirit: call `policy()` to derive variants. */
export const POLICIES: Readonly<Record<string, CollectionPolicy>> = Object.freeze(
  Object.fromEntries(
    (
      [
        base({
          product: "veil",
          display: "VEIL</>",
          selfServe: true,
          licence: "standard",
          sources: ["browser_vitals", "location"],
          rate: { browser_vitals: 60_000, location: 30_000 },
          maxPerMinute: { browser_vitals: 2 },
          extraFields: { browser_vitals: ["sidebarOpen", "tabIdHash"] },
        }),
        base({
          product: "spectre",
          display: "+SPCTR™",
          selfServe: true,
          licence: "standard",
          sources: ["mail_metadata", "app_activity", "location"],
          rate: { mail_metadata: 0, app_activity: 0, location: 120_000 },
          extraFields: { mail_metadata: ["workspaceId", "dealId", "direction", "count"], app_activity: ["workspaceId", "feature", "action", "industry", "stage", "outcome", "valueUsd", "cycleDays"] },
        }),
        base({
          product: "fabric",
          display: "FABRIC",
          selfServe: true,
          licence: "standard",
          sources: ["app_activity", "mail_metadata"],
          rate: { app_activity: 0, mail_metadata: 0 },
          extraFields: { app_activity: ["threadId", "callSeconds", "feature", "action", "messages"] },
        }),
        base({
          product: "eon",
          display: "E(O)N",
          selfServe: true,
          military: true,
          licence: "standard",
          sources: ["sensor", "app_activity", "location"],
          rate: { sensor: 5_000, app_activity: 0, location: 10_000 },
          extraFields: { sensor: ["deviceSerialIndex", "feature", "action", "sessionId"] },
        }),
        base({
          product: "aether",
          display: "ÆTHER™",
          selfServe: true,
          military: true,
          licence: "standard",
          sources: ["location", "sensor"],
          rate: { location: 30_000, sensor: 10_000 },
          extraFields: { sensor: ["nodeHops", "latencyMs"] },
        }),
        base({
          product: "architect",
          display: ":\\ARCHITECT\\",
          selfServe: false,
          licence: "standard",
          sources: ["app_activity"],
          rate: { app_activity: 0 },
          extraFields: { app_activity: ["scoreId", "stage"] },
        }),
        base({
          product: "scalvs",
          display: "SCALVS.ai™",
          selfServe: true,
          licence: "standard",
          sources: ["app_activity"],
          rate: { app_activity: 0 },
          extraFields: { app_activity: ["agentType", "success"] },
        }),
        base({
          product: "metatron",
          display: "METATRON",
          selfServe: true,
          licence: "standard",
          sources: ["forecast_feature"],
          rate: { forecast_feature: 0 },
        }),
        base({
          product: "cumulus",
          display: "Cumulus://Cloud™",
          selfServe: true,
          licence: "standard",
          sources: ["app_activity", "media"],
          rate: { app_activity: 0, media: 0 },
          extraFields: { app_activity: ["feature", "action", "vaultPath", "version"], media: ["vaultPath", "version", "frames"] },
        }),
        base({
          product: "firm",
          display: "FIRM™",
          selfServe: true,
          licence: "standard",
          sources: ["app_activity"],
          rate: { app_activity: 0 },
          extraFields: { app_activity: ["tokenSymbol", "feature", "action", "amountBucket"] },
        }),
        base({
          product: "firmament",
          display: "Firmament Network™",
          selfServe: true,
          licence: "standard",
          sources: ["app_activity"],
          rate: { app_activity: 0 },
          extraFields: { app_activity: ["recordType", "feature", "action", "seq"] },
        }),
        base({
          product: "eidetic",
          display: "ei·det·ic™",
          selfServe: false,
          licence: "hard",
          sources: ["mail_metadata", "app_activity", "location"],
          rate: { mail_metadata: 0, app_activity: 0, location: 300_000 },
          minQuality: 0.5,
          retentionDays: 30,
          extraFields: { app_activity: ["feature", "action", "subjectKey", "matches"] },
        }),
        base({
          product: "cumulus-exchange",
          display: "Cumulus Exchange",
          selfServe: true,
          licence: "standard",
          sources: ["app_activity", "mail_metadata"],
          rate: { app_activity: 0, mail_metadata: 0 },
          extraFields: { app_activity: ["datasetId", "feature", "action"] },
        }),
        base({
          product: "odin",
          display: "ODIN°™",
          selfServe: false,
          military: true,
          licence: "hard",
          sources: ["location", "sensor", "media"],
          rate: { location: 5_000, sensor: 1_000, media: 0 },
          minQuality: 0.5,
          extraFields: { media: ["missionId"], sensor: ["missionId"], location: ["missionId"] },
        }),
      ] satisfies PolicyInput[]
    ).map((p) => [p.product, policy(p)]),
  ),
);
