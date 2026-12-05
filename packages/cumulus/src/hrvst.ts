/**
 * HRVST for Cumulus://Cloud.
 *
 * A vault change is a path, an action and a version; a capture that lands is facts about the file,
 * not its bytes. The vault's own crypto stays in Cloud, so nothing here can read a stored file.
 */
import { cumulusCollector, captureVaultChange, captureVaultMedia } from "@infinitum/hrvst/cumulus";
import type { GrantStore, Transport } from "@infinitum/hrvst";

export interface VaultTarget {
  owner: string;
  transport: Transport;
  consent: GrantStore;
  now?: () => Date;
}

export interface VaultFact {
  path: string;
  action: "upload" | "version" | "share" | "delete";
  version: number;
}

function collectorFor(target: VaultTarget) {
  return cumulusCollector({
    owner: target.owner,
    transport: target.transport,
    consent: target.consent,
    ...(target.now ? { now: target.now } : {}),
  });
}

/** Record one vault change. */
export function captureVault(target: VaultTarget, fact: VaultFact) {
  return captureVaultChange(collectorFor(target), fact.path, fact.action, fact.version);
}

/** Record a capture stored in the vault: kind, frame count and size, never the pixels. */
export function captureStoredMedia(target: VaultTarget, path: string, version: number, frames: number, byteSize: number) {
  return captureVaultMedia(collectorFor(target), path, version, frames, byteSize);
}

/**
 * The vault path as HRVST should record it: leading slash kept, a trailing slash dropped, a deep
 * path shortened to its last three segments so a folder name alone does not leak a project.
 */
export function recordPath(path: string): string {
  const clean = path.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  return parts.length <= 3 ? `/${parts.join("/")}` : `/…/${parts.slice(-3).join("/")}`;
}

/** Vault paths belong to one person; anything under another's prefix is not theirs to record. */
export function inVault(path: string, mount: string): boolean {
  const a = `/${path.replace(/\\/g, "/").replace(/^\/+/, "")}/`;
  const b = `/${mount.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")}/`;
  return a.startsWith(b);
}
