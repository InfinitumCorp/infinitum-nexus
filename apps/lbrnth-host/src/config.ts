import { readFileSync } from "node:fs";

/** Public Supabase Root 2021 CA (sha256 80:70:25:AD:…:CA:FA), from Supabase's published download. */
const SUPABASE_ROOT_CA = new URL("../certs/supabase-root-2021.crt", import.meta.url);

/**
 * Labyrinth host configuration, read from the environment (Cloud Run secrets and variables).
 * Nothing here has a default secret, and a missing value keeps /api/labyrinth at 503.
 *
 *   LBRNTH_MASTER_KEY     canonical base64, 64 bytes (512-bit, Secret Manager). A legacy 32-byte
 *                         key still starts the host, but then each organization key carries only
 *                         256 bits; move to a 64-byte key with move-cli (docs/ENCRYPTION.md)
 *   DATABASE_URL          Supabase Postgres connection string (Secret Manager)
 *   DATABASE_CA_PEM       optional PEM of the database CA. Unset: Supabase hosts use the bundled
 *                         Supabase Root 2021 CA (certs/), other hosts the system CAs
 *   CID_DIRECTORY_KEY     service key for id.cumuluscloud.app's labyrinth directory (Secret Manager)
 *   CID_DIRECTORY_URL     default https://id.cumuluscloud.app/api/id/labyrinth-directory
 *   LBRNTH_ENTITLED_ORGS  optional comma-separated operator allowlist of CID org ids
 *   PORT                  set by Cloud Run (default 8080)
 */
export interface HostConfig {
  masterKey: Uint8Array;
  databaseUrl: string;
  databaseCa?: string;
  directoryUrl: string;
  directoryKey: string;
  entitledOrgs: () => string[];
}

export function hostConfigFromEnv(env: Record<string, string | undefined>): { config?: HostConfig; missing: string[] } {
  const missing = ["LBRNTH_MASTER_KEY", "DATABASE_URL", "CID_DIRECTORY_KEY"].filter(name => !env[name]);
  if (missing.length) return { missing };
  const encoded = env.LBRNTH_MASTER_KEY!;
  const masterKey = Buffer.from(encoded, "base64");
  if ((masterKey.length !== 64 && masterKey.length !== 32) || masterKey.toString("base64") !== encoded) {
    throw new Error("LBRNTH_MASTER_KEY must be a canonical base64 64-byte (512-bit) secret, or a legacy 32-byte one");
  }
  if (masterKey.length === 32) console.warn("Labyrinth host: LBRNTH_MASTER_KEY is 32 bytes; organization keys carry 256 bits. Rotate to a 64-byte key.");
  const databaseUrl = env.DATABASE_URL!;
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) throw new Error("DATABASE_URL must be a postgres:// URL");
  const directoryKey = env.CID_DIRECTORY_KEY!;
  if (directoryKey.length < 32 || directoryKey.length > 512) throw new Error("CID_DIRECTORY_KEY must be 32-512 characters");
  return {
    missing: [],
    config: {
      masterKey: new Uint8Array(masterKey),
      databaseUrl,
      databaseCa: env.DATABASE_CA_PEM || (new URL(databaseUrl).hostname.endsWith(".supabase.com") ? readFileSync(SUPABASE_ROOT_CA, "utf8") : undefined),
      directoryUrl: env.CID_DIRECTORY_URL || "https://id.cumuluscloud.app/api/id/labyrinth-directory",
      directoryKey,
      // Read on every request so an operator change takes effect on the next revision.
      entitledOrgs: () => (env.LBRNTH_ENTITLED_ORGS ?? "").split(",").map(x => x.trim()).filter(Boolean),
    },
  };
}
