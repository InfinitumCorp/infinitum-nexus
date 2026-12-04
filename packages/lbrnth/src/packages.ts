import { createHash } from "node:crypto";

/**
 * Package registry policy (Labyrinth item 6): names, versions, immutability,
 * tenant namespacing and integrity digests for npm and generic packages.
 *
 * Pure logic. Storage and HTTP routes call these before writing anything.
 */

export type PackageKind = "npm" | "generic";

export type PackagePolicyCode = "invalid-name" | "invalid-version" | "namespace-not-owned" | "version-exists";

export class PackagePolicyError extends Error {
  readonly code: PackagePolicyCode;
  constructor(code: PackagePolicyCode, message: string) {
    super(message);
    this.code = code;
    this.name = "PackagePolicyError";
  }
}

const NPM_NAME_PART = /^[a-z0-9][a-z0-9._~-]*$/;
const GENERIC_NAME = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** npm: `name` or `@scope/name`. The scope is the owning organization's namespace. */
export function parseNpmName(name: string): { scope: string | null; bare: string } {
  if (name.length === 0 || name.length > 214) throw new PackagePolicyError("invalid-name", "npm name length must be 1-214");
  if (name !== name.toLowerCase()) throw new PackagePolicyError("invalid-name", "npm names are lowercase");
  if (name.startsWith("@")) {
    const slash = name.indexOf("/");
    if (slash <= 1 || slash === name.length - 1 || name.indexOf("/", slash + 1) !== -1) {
      throw new PackagePolicyError("invalid-name", "scoped npm names are @scope/name");
    }
    const scope = name.slice(1, slash);
    const bare = name.slice(slash + 1);
    if (!NPM_NAME_PART.test(scope) || !NPM_NAME_PART.test(bare)) throw new PackagePolicyError("invalid-name", "invalid npm name characters");
    return { scope, bare };
  }
  if (!NPM_NAME_PART.test(name)) throw new PackagePolicyError("invalid-name", "invalid npm name characters");
  return { scope: null, bare: name };
}

export function parseGenericName(name: string): string {
  if (!GENERIC_NAME.test(name)) throw new PackagePolicyError("invalid-name", "generic names are 1-128 lowercase letters, digits, dots, dashes or underscores");
  return name;
}

export function assertSemver(version: string): void {
  if (!SEMVER.test(version)) throw new PackagePolicyError("invalid-version", `not a semantic version: ${version}`);
}

/**
 * Tenant isolation: an npm scope must be the organization's own slug. A package in
 * another organization's scope, or an unscoped npm name, is refused for a tenant
 * that publishes into a namespace; unscoped names are never allowed for publishing.
 */
export function assertOwnedNpmNamespace(orgSlug: string, name: string): void {
  const { scope } = parseNpmName(name);
  if (scope === null) throw new PackagePolicyError("namespace-not-owned", "publish npm packages under @<org-slug>/name");
  if (scope !== orgSlug) throw new PackagePolicyError("namespace-not-owned", `scope @${scope} is not owned by this organization`);
}

/** Storage key that always includes the organization, so names cannot collide across tenants. */
export function packageStorageKey(orgId: string, kind: PackageKind, name: string, version: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId)) throw new PackagePolicyError("invalid-name", "invalid organization id");
  return ["pkg", orgId, kind, name, version].map(part => encodeURIComponent(part)).join("/");
}

/** Versions are immutable: a published version can never be replaced or re-uploaded. */
export function assertNewVersion(published: ReadonlySet<string>, version: string): void {
  if (published.has(version)) throw new PackagePolicyError("version-exists", `version ${version} is already published and cannot be replaced`);
}

/** npm-style Subresource Integrity digest, `sha512-<base64>`. */
export function integrityDigest(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

export function verifyIntegrity(bytes: Uint8Array, expected: string): boolean {
  return integrityDigest(bytes) === expected;
}
