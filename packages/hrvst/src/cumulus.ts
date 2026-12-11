/**
 * Cumulus://Cloud feeds HRVST the shape of the vault: what kind of change happened to which path and
 * at which version. File bytes stay in Cloud; HRVST keeps the facts.
 */
import { inWire, type InWireOptions } from "./inwire.ts";
import type { Collector } from "./hub.ts";

export const CUMULUS_SOURCES = ["app_activity", "media"] as const;

/** The Cumulus collector for one owner. */
export function cumulusCollector(options: InWireOptions): Collector {
  return inWire("cumulus", options);
}

export type VaultAction = "upload" | "version" | "share" | "delete";

/** Record a vault change by path, never by content. */
export function captureVaultChange(collector: Collector, vaultPath: string, action: VaultAction, version: number) {
  return collector.collect({ source: "app_activity", vaultPath, version, feature: `vault.${action}`, action });
}

/** Record a capture that landed in the vault, as facts rather than pixels. */
export function captureVaultMedia(collector: Collector, vaultPath: string, version: number, frames: number, byteSize: number) {
  return collector.collect({ source: "media", vaultPath, version, shot: "photo", frames, byteSize });
}
