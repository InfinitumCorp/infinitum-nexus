/**
 * Dependency alerts (Labyrinth item 8). Matches a repository's locked packages against a
 * supplied advisory list. Advisory data is an input: this module never fetches it.
 *
 * Version ranges are a strict subset of semver so that matching is auditable:
 * comma-separated comparators (`<`, `<=`, `>`, `>=`, `=`) over plain x.y.z versions.
 * Pre-release or build-metadata versions and any other range syntax are refused, so a
 * malformed advisory fails closed instead of silently matching nothing.
 */

export type AdvisorySeverity = "low" | "moderate" | "high" | "critical";

export interface Advisory {
  readonly id: string;
  readonly packageName: string;
  /** Comparator set, e.g. `<4.17.21` or `>=2.0.0,<2.3.1`. */
  readonly vulnerableRange: string;
  readonly severity: AdvisorySeverity;
  readonly summary: string;
  /** First patched version, if one exists. */
  readonly patchedVersion?: string;
}

export interface LockedPackage {
  readonly name: string;
  readonly version: string;
}

export interface DependencyAlert {
  readonly advisoryId: string;
  readonly packageName: string;
  readonly installedVersion: string;
  readonly severity: AdvisorySeverity;
  readonly summary: string;
  readonly patchedVersion: string | null;
}

export class DependencyAlertError extends Error {
  constructor(message: string) { super(message); this.name = "DependencyAlertError"; }
}

const SEVERITIES: readonly AdvisorySeverity[] = ["low", "moderate", "high", "critical"];
const PLAIN_VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const COMPARATOR = /^(<=|>=|<|>|=)(\d+\.\d+\.\d+)$/;

export type Version = readonly [number, number, number];

export function parsePlainVersion(raw: string): Version {
  const match = PLAIN_VERSION.exec(raw);
  if (!match) throw new DependencyAlertError(`Unsupported version: ${JSON.stringify(raw).slice(0, 64)}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

type Comparator = { op: "<" | "<=" | ">" | ">=" | "="; version: Version };

/** Parses a comparator set. Throws `DependencyAlertError` for anything outside the supported subset. */
export function parseRange(range: string): Comparator[] {
  if (typeof range !== "string" || range.length === 0 || range.length > 128) throw new DependencyAlertError("Range is missing or too long");
  return range.split(",").map(part => {
    const match = COMPARATOR.exec(part.trim());
    if (!match) throw new DependencyAlertError(`Unsupported range part: ${JSON.stringify(part.trim()).slice(0, 32)}`);
    return { op: match[1] as Comparator["op"], version: parsePlainVersion(match[2] as string) };
  });
}

export function rangeContains(range: string, version: string): boolean {
  const v = parsePlainVersion(version);
  return parseRange(range).every(({ op, version: bound }) => {
    const c = compareVersions(v, bound);
    switch (op) {
      case "<": return c < 0;
      case "<=": return c <= 0;
      case ">": return c > 0;
      case ">=": return c >= 0;
      case "=": return c === 0;
    }
  });
}

/** Validates an advisory before use. Throws `DependencyAlertError` on any unsupported field. */
export function assertAdvisory(advisory: Advisory): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(advisory.id)) throw new DependencyAlertError("Advisory id is not valid");
  if (typeof advisory.packageName !== "string" || advisory.packageName.length === 0 || advisory.packageName.length > 214) throw new DependencyAlertError("Advisory package name is not valid");
  if (!SEVERITIES.includes(advisory.severity)) throw new DependencyAlertError("Advisory severity is not valid");
  if (advisory.patchedVersion !== undefined) parsePlainVersion(advisory.patchedVersion);
  parseRange(advisory.vulnerableRange);
}

/**
 * Alerts for every locked package that falls inside an advisory's vulnerable range.
 * Output is sorted by severity (critical first), then package and advisory id.
 */
export function dependencyAlerts(locked: readonly LockedPackage[], advisories: readonly Advisory[]): DependencyAlert[] {
  for (const advisory of advisories) assertAdvisory(advisory);
  const alerts: DependencyAlert[] = [];
  for (const pkg of locked) {
    for (const advisory of advisories) {
      if (advisory.packageName !== pkg.name) continue;
      if (!rangeContains(advisory.vulnerableRange, pkg.version)) continue;
      alerts.push({
        advisoryId: advisory.id,
        packageName: pkg.name,
        installedVersion: pkg.version,
        severity: advisory.severity,
        summary: advisory.summary,
        patchedVersion: advisory.patchedVersion ?? null,
      });
    }
  }
  const rank = (s: AdvisorySeverity) => SEVERITIES.indexOf(s);
  return alerts.sort((a, b) => rank(b.severity) - rank(a.severity) || a.packageName.localeCompare(b.packageName) || a.advisoryId.localeCompare(b.advisoryId));
}

/**
 * Parses `package-lock.json` (lockfileVersion 2 or 3) into locked packages. Only registry
 * entries with a plain version are returned; workspace links, file and git sources are skipped.
 */
export function lockedPackagesFromPackageLock(json: string): LockedPackage[] {
  if (json.length > 16 * 1024 * 1024) throw new DependencyAlertError("Lockfile is too large");
  let lock: unknown;
  try { lock = JSON.parse(json); } catch { throw new DependencyAlertError("Lockfile is not valid JSON"); }
  if (!lock || typeof lock !== "object") throw new DependencyAlertError("Lockfile is not an object");
  const version = (lock as { lockfileVersion?: unknown }).lockfileVersion;
  if (version !== 2 && version !== 3) throw new DependencyAlertError("Unsupported lockfile version");
  const packages = (lock as { packages?: unknown }).packages;
  if (!packages || typeof packages !== "object") throw new DependencyAlertError("Lockfile has no packages map");
  const out = new Map<string, LockedPackage>();
  for (const [path, entry] of Object.entries(packages as Record<string, unknown>)) {
    if (path === "" || !path.startsWith("node_modules/")) continue;
    const e = entry as { version?: unknown; link?: unknown; resolved?: unknown };
    if (e.link === true || typeof e.version !== "string") continue;
    if (typeof e.resolved === "string" && !e.resolved.startsWith("https://")) continue;
    if (!PLAIN_VERSION.test(e.version)) continue;
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    out.set(`${name}@${e.version}`, { name, version: e.version });
  }
  return [...out.values()];
}
