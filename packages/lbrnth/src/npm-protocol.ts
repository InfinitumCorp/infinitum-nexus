import { LabyrinthError } from "./model.ts";
import { parseNpmName } from "./packages.ts";

/**
 * npm wire protocol for the Labyrinth packages registry (Labyrinth item 6). This module is pure: it turns the stored
 * versions of one npm package into the packument document npm clients read, and maps request paths back to a package
 * name and version. The HTTP layer supplies the configured public origin, so a Host header can never change the URLs
 * handed to clients. Tarball bytes stay in the organization's own storage and are checked by the registry service.
 */

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

export interface NpmStoredVersion {
  version: string;
  integrity: string;
  size: number;
  publishedAt: string;
}

export interface NpmPackument {
  name: string;
  "dist-tags": { latest?: string };
  versions: Record<string, {
    name: string;
    version: string;
    dist: { tarball: string; integrity: string; unpackedSize: number };
  }>;
  time: Record<string, string>;
}

/** Compares two semantic versions by precedence (build metadata ignored). Returns negative, zero or positive. */
export function compareSemver(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) throw new LabyrinthError("invalid", "not a semantic version");
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  const preA = pa[4] ?? "";
  const preB = pb[4] ?? "";
  if (preA === preB) return 0;
  if (preA === "") return 1; // a release outranks its prerelease
  if (preB === "") return -1;
  const ida = preA.slice(1).split(".");
  const idb = preB.slice(1).split(".");
  for (let i = 0; i < Math.min(ida.length, idb.length); i++) {
    if (ida[i] === idb[i]) continue;
    const na = /^\d+$/.test(ida[i]);
    const nb = /^\d+$/.test(idb[i]);
    if (na && nb) return Number(ida[i]) - Number(idb[i]);
    if (na !== nb) return na ? -1 : 1; // numeric identifiers rank below alphanumeric ones
    return ida[i] < idb[i] ? -1 : 1;
  }
  return ida.length - idb.length;
}

/** The `latest` tag: the highest release (no prerelease). If only prereleases exist, the highest of those. */
export function latestVersion(versions: readonly NpmStoredVersion[]): string | undefined {
  const stable = versions.filter(v => !SEMVER.exec(v.version)?.[4]);
  const pool = stable.length > 0 ? stable : versions;
  let best: string | undefined;
  for (const v of pool) {
    if (best === undefined || compareSemver(v.version, best) > 0) best = v.version;
  }
  return best;
}

/** Tarball file name npm expects: `<bare>-<version>.tgz`, where `<bare>` is the name without its scope. */
export function tarballFileName(name: string, version: string): string {
  return `${parseNpmName(name).bare}-${version}.tgz`;
}

/**
 * Builds the packument for one npm package. `origin` is the configured public origin (for example
 * `https://labyrinth.example`), without a trailing slash; every tarball URL is built from it.
 */
export function npmPackument(name: string, versions: readonly NpmStoredVersion[], origin: string): NpmPackument {
  parseNpmName(name);
  const base = origin.replace(/\/+$/, "");
  const out: NpmPackument = { name, "dist-tags": {}, versions: {}, time: {} };
  for (const v of versions) {
    out.versions[v.version] = {
      name,
      version: v.version,
      dist: {
        tarball: `${base}/${name}/-/${tarballFileName(name, v.version)}`,
        integrity: v.integrity,
        unpackedSize: v.size,
      },
    };
    out.time[v.version] = v.publishedAt;
  }
  const latest = latestVersion(versions);
  if (latest !== undefined) out["dist-tags"].latest = latest;
  return out;
}

export interface NpmRequestTarget {
  kind: "packument" | "tarball";
  name: string;
  /** Present for tarball requests. */
  version?: string;
}

/**
 * Maps an incoming path to what npm asked for. Accepts `/name`, `/@scope/name` and the encoded form `/@scope%2fname` that
 * npm clients send. Tarball paths are `/<name>/-/<bare>-<version>.tgz`; the file name must match the name and version.
 * Returns null for anything else, so unknown paths fall through to a 404 at the HTTP layer.
 */
export function parseNpmRequestPath(pathname: string): NpmRequestTarget | null {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname.replace(/%2[fF]/g, "\u0000"));
  } catch {
    return null;
  }
  path = path.replace(/\u0000/g, "/").replace(/^\/+/, "");
  if (path.length === 0 || path.includes("..")) return null;

  const dash = path.indexOf("/-/");
  if (dash !== -1) {
    const name = path.slice(0, dash);
    const file = path.slice(dash + 3);
    if (!file.endsWith(".tgz")) return null;
    const version = versionFromTarball(name, file);
    if (version === null) return null;
    return isValidName(name) ? { kind: "tarball", name, version } : null;
  }
  return isValidName(path) ? { kind: "packument", name: path } : null;
}

function isValidName(name: string): boolean {
  try {
    parseNpmName(name);
    return true;
  } catch {
    return false;
  }
}

function versionFromTarball(name: string, file: string): string | null {
  let bare: string;
  try {
    bare = parseNpmName(name).bare;
  } catch {
    return null;
  }
  const stem = file.slice(0, -".tgz".length);
  if (!stem.startsWith(`${bare}-`)) return null;
  const version = stem.slice(bare.length + 1);
  return SEMVER.test(version) ? version : null;
}
