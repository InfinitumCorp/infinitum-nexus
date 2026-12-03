import { deriveLegacyV1Key, deriveOrgKey512 } from "./cipher512.ts";
import { EncryptedFileStorage } from "./storage.ts";
import type { CidLabyrinthOptions } from "./auth.ts";

/** Decodes a canonical base64 secret of one of the allowed lengths. */
export function decodeCanonicalSecret(encoded: string, lengths: number[], name: string): Buffer {
  const key = Buffer.from(encoded, "base64");
  if (!lengths.includes(key.length) || key.toString("base64") !== encoded) throw new Error(`${name} must be a canonical base64 ${lengths.join(" or ")}-byte secret`);
  return key;
}

/**
 * Operator configuration only. No key generation, free entitlement, or insecure fallback.
 * LBRNTH_MASTER_KEY: 64 bytes (512-bit root, recommended) or 32 bytes (existing deployments).
 * LBRNTH_LEGACY_MASTER_KEY: optional 32-byte root for reading v1 snapshots when the master is 64 bytes.
 * Per-organization keys are HKDF-SHA-512 derived (v2, 512-bit). Data is always written as lbrnth-enc-v2.
 */
export function labyrinthFromEnvironment(env: Record<string, string | undefined>, path: string): Pick<CidLabyrinthOptions, "storage" | "entitled"> | undefined {
  if (!env.LBRNTH_MASTER_KEY) return undefined;
  const root = decodeCanonicalSecret(env.LBRNTH_MASTER_KEY, [32, 64], "LBRNTH_MASTER_KEY");
  const legacyRoot = root.length === 32
    ? root
    : env.LBRNTH_LEGACY_MASTER_KEY ? decodeCanonicalSecret(env.LBRNTH_LEGACY_MASTER_KEY, [32], "LBRNTH_LEGACY_MASTER_KEY") : undefined;
  return {
    storage: new EncryptedFileStorage(
      path,
      org => new Uint8Array(deriveOrgKey512(root, org)),
      legacyRoot ? org => new Uint8Array(deriveLegacyV1Key(legacyRoot, org)) : undefined,
    ),
    // An operator-managed initial entitlement adapter; replace with trusted billing in hosted deployments.
    entitled: org => (env.LBRNTH_ENTITLED_ORGS ?? "").split(",").map(x => x.trim()).filter(Boolean).includes(org),
  };
}
