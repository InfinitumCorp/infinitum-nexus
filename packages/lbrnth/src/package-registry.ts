import { LabyrinthError } from "./model.ts";
import { PackagePolicyError, assertNewVersion, assertOwnedNpmNamespace, assertSemver, parseGenericName, parseNpmName, verifyIntegrity } from "./packages.ts";
import { hashBytes } from "./integrity.ts";
import type { PackageKind } from "./packages.ts";

/**
 * Packages registry state (Labyrinth item 6). Versions are immutable: a published version is never replaced. An admin can
 * delete a whole version (for example one published by mistake); the bytes stay only while another version still uses them.
 * Package bytes live in the organization's own `packageObjects`, keyed by SHA-256, inside the encrypted snapshot, so the
 * organization byte budget and encryption apply and no other organization can address them.
 */
export const PACKAGES_PER_ORG = 500;
export const VERSIONS_PER_PACKAGE = 1000;
/** Same ceiling as release assets: the base64 body must fit the 2 MiB request limit. */
export const PACKAGE_MAX_BYTES = 1024 * 1024;

export interface StoredPackageVersion {
  version: string;
  /** npm-style Subresource Integrity, `sha512-<base64>`, computed once at publish time. */
  integrity: string;
  size: number;
  /** SHA-256 hex of the bytes; also the key into the organization's `packageObjects`. */
  object: string;
  publishedBy: string;
  publishedAt: string;
}
export interface StoredPackage {
  kind: PackageKind;
  name: string;
  versions: StoredPackageVersion[];
}

export interface PackageVersionSummary {
  version: string; integrity: string; size: number; sha256: string; publishedBy: string; publishedAt: string;
}
export interface PackageSummary {
  kind: PackageKind; name: string; versions: PackageVersionSummary[];
}

const POLICY_STATUS: Record<PackagePolicyError["code"], LabyrinthError["code"]> = {
  "invalid-name": "invalid",
  "invalid-version": "invalid",
  "namespace-not-owned": "forbidden",
  "version-exists": "conflict",
};

const invalid = (message: string): never => {
  throw new LabyrinthError("invalid", message);
};

/** Runs a policy check and converts its error into the Labyrinth error code the HTTP layer maps. */
export function policy<T>(check: () => T): T {
  try {
    return check();
  } catch (err) {
    if (err instanceof PackagePolicyError) throw new LabyrinthError(POLICY_STATUS[err.code], err.message);
    throw err;
  }
}

export function validPackageKind(kind: unknown): PackageKind {
  if (kind === "npm" || kind === "generic") return kind;
  return invalid("Package kind must be npm or generic");
}

/**
 * Validates a package name for one kind. npm names must be scoped to the publishing organization's slug, so a tenant
 * cannot publish into another tenant's namespace or an unscoped name.
 */
export function validPackageName(orgSlug: string, kind: PackageKind, name: unknown, forPublish: boolean): string {
  if (typeof name !== "string") return invalid("Package name required");
  return policy(() => {
    if (kind === "npm") {
      if (forPublish) assertOwnedNpmNamespace(orgSlug, name);
      else parseNpmName(name);
      return name;
    }
    return parseGenericName(name);
  });
}

export function validPackageVersion(version: unknown): string {
  if (typeof version !== "string") return invalid("Version required");
  return policy(() => { assertSemver(version); return version; });
}

/** npm tarballs are gzip archives; generic packages accept any non-empty bytes. */
export function checkPackageBytes(kind: PackageKind, bytes: Uint8Array): void {
  if (bytes.length === 0) invalid("Package content is empty");
  if (bytes.length > PACKAGE_MAX_BYTES) invalid(`A package file is at most ${PACKAGE_MAX_BYTES} bytes`);
  if (kind === "npm" && !(bytes[0] === 0x1f && bytes[1] === 0x8b)) invalid("npm packages must be gzip-compressed tarballs");
}

export function findPackage(packages: readonly StoredPackage[], kind: PackageKind, name: string): StoredPackage | undefined {
  return packages.find(p => p.kind === kind && p.name === name);
}

export function packageVersionSummary(v: StoredPackageVersion): PackageVersionSummary {
  return { version: v.version, integrity: v.integrity, size: v.size, sha256: v.object, publishedBy: v.publishedBy, publishedAt: v.publishedAt };
}

export function packageSummary(p: StoredPackage): PackageSummary {
  return { kind: p.kind, name: p.name, versions: p.versions.map(packageVersionSummary) };
}

/** Checks the immutability rule and the per-package version cap before a new version is written. */
export function assertCanAddVersion(pkg: StoredPackage | undefined, version: string): void {
  const published = new Set((pkg?.versions ?? []).map(v => v.version));
  policy(() => assertNewVersion(published, version));
  if ((pkg?.versions.length ?? 0) >= VERSIONS_PER_PACKAGE) throw new LabyrinthError("capacity", `A package holds at most ${VERSIONS_PER_PACKAGE} versions`);
}

/** Verifies stored bytes against the digest and the integrity string recorded at publish time. */
export function verifyStoredPackageBytes(v: StoredPackageVersion, bytes: Uint8Array): void {
  if (bytes.length !== v.size || hashBytes(bytes) !== v.object || !verifyIntegrity(bytes, v.integrity)) {
    throw new LabyrinthError("integrity", "Stored package failed its integrity check");
  }
}
