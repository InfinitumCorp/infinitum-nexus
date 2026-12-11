/**
 * Durable state for the service: consent, accounts, silo and outbox, as one JSON file written
 * through a temp file and rename so a crash cannot leave half a file.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ConsentGrant } from "./consent.ts";
import type { ConnectedAccount } from "./account.ts";

export interface PersistedState {
  version: 1;
  consents: ConsentGrant[];
  accounts: ConnectedAccount[];
  silo: unknown[];
  outbox?: unknown[];
}

/** The state file inside a data directory. */
export function vaultPath(dataDir: string): string {
  return join(dataDir, "hrvst-state.json");
}

export function saveState(file: string, state: PersistedState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, file);
}

export function loadState(file: string): PersistedState | null {
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`unreadable state file ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const s = parsed as Partial<PersistedState>;
  if (!s || s.version !== 1 || !Array.isArray(s.consents) || !Array.isArray(s.accounts) || !Array.isArray(s.silo)) {
    throw new Error(`state file ${file} is not a version 1 HRVST state`);
  }
  // Everything else in the file is kept: a service restores from its own fields, not just these.
  return { ...(parsed as PersistedState), version: 1, consents: s.consents, accounts: s.accounts, silo: s.silo, outbox: s.outbox ?? [] };
}
