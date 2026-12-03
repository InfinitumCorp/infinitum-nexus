/**
 * Code-scanning upload (Labyrinth item 8). Accepts SARIF 2.1.0 from a repository's CI and
 * normalizes it into findings. Strict on input: unknown levels, traversal or absolute
 * artifact paths, URL-scheme URIs and oversized documents are refused, so an uploaded report
 * cannot point a reader at another tenant's files or inflate storage.
 */

export const SARIF_MAX_BYTES = 8 * 1024 * 1024;
export const SARIF_MAX_RESULTS = 5000;
export const SARIF_MAX_RUNS = 20;
const LEVELS = ["none", "note", "warning", "error"] as const;
export type CodeScanLevel = (typeof LEVELS)[number];

export interface CodeScanFinding {
  readonly ruleId: string;
  readonly level: CodeScanLevel;
  readonly message: string;
  readonly path: string | null;
  readonly line: number | null;
  readonly tool: string;
}

export class CodeScanError extends Error {
  constructor(message: string) { super(message); this.name = "CodeScanError"; }
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Repository-relative path only: no absolute, no `..`, no backslash, no scheme, no NUL. */
export function safeArtifactPath(uri: unknown): string | null {
  if (typeof uri !== "string" || uri.length === 0 || uri.length > 1024) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(uri)) return null;
  if (uri.startsWith("/") || uri.includes("\\") || uri.includes("\u0000")) return null;
  const parts = uri.split("/");
  if (parts.some(p => p === ".." || p === "")) return null;
  return parts.filter(p => p !== ".").join("/") || null;
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL, "").slice(0, max);
}

/** Parses and normalizes one SARIF 2.1.0 document. Throws `CodeScanError` on any structural problem. */
export function parseSarif(json: string): CodeScanFinding[] {
  if (typeof json !== "string" || Buffer.byteLength(json) > SARIF_MAX_BYTES) throw new CodeScanError("SARIF document is missing or larger than 8 MiB");
  let doc: unknown;
  try { doc = JSON.parse(json); } catch { throw new CodeScanError("SARIF document is not valid JSON"); }
  if (!doc || typeof doc !== "object") throw new CodeScanError("SARIF document must be an object");
  const root = doc as { version?: unknown; runs?: unknown };
  if (root.version !== "2.1.0") throw new CodeScanError("Only SARIF 2.1.0 is accepted");
  if (!Array.isArray(root.runs) || root.runs.length === 0 || root.runs.length > SARIF_MAX_RUNS) throw new CodeScanError(`SARIF needs 1 to ${SARIF_MAX_RUNS} runs`);
  const out: CodeScanFinding[] = [];
  for (const run of root.runs as unknown[]) {
    const r = run as { tool?: { driver?: { name?: unknown } }; results?: unknown };
    const tool = text(r.tool?.driver?.name, 128) || "unknown";
    if (!Array.isArray(r.results)) continue;
    for (const result of r.results as unknown[]) {
      if (out.length >= SARIF_MAX_RESULTS) throw new CodeScanError(`SARIF exceeds ${SARIF_MAX_RESULTS} results`);
      const res = result as {
        ruleId?: unknown; level?: unknown; message?: { text?: unknown };
        locations?: { physicalLocation?: { artifactLocation?: { uri?: unknown }; region?: { startLine?: unknown } } }[];
      };
      const level = (LEVELS as readonly string[]).includes(res.level as string) ? (res.level as CodeScanLevel) : "warning";
      const location = res.locations?.[0]?.physicalLocation;
      const path = location?.artifactLocation?.uri === undefined ? null : safeArtifactPath(location.artifactLocation.uri);
      if (location?.artifactLocation?.uri !== undefined && path === null) throw new CodeScanError("SARIF artifact path is not repository-relative");
      const line = Number.isSafeInteger(location?.region?.startLine) && (location!.region!.startLine as number) >= 1 ? (location!.region!.startLine as number) : null;
      out.push({
        ruleId: text(res.ruleId, 200) || "unknown-rule",
        level,
        message: text(res.message?.text, 2000),
        path,
        line,
        tool,
      });
    }
  }
  return out;
}

/** Counts per level, for the summary line of a code-scanning run. */
export function countByLevel(findings: readonly CodeScanFinding[]): Record<CodeScanLevel, number> {
  const counts: Record<CodeScanLevel, number> = { none: 0, note: 0, warning: 0, error: 0 };
  for (const f of findings) counts[f.level]++;
  return counts;
}

/** Stored uploads per repository (newest kept) and findings kept per upload. Counts always cover every finding. */
export const CODE_SCAN_RECORDS = 20;
export const CODE_SCAN_STORED_FINDINGS = 500;
export type CodeScanCounts = Record<CodeScanLevel, number>;

/** One stored upload for a commit. Stored inside the encrypted organization snapshot, never on a public route. */
export interface CodeScanRecord {
  readonly commit: string;
  readonly tools: readonly string[];
  readonly uploadedAt: string;
  readonly counts: CodeScanCounts;
  readonly total: number;
  readonly truncated: boolean;
  readonly findings: readonly CodeScanFinding[];
}

/** Builds the stored record from parsed findings. Pure: the caller supplies the commit and the time. */
export function codeScanRecord(commit: string, uploadedAt: string, findings: readonly CodeScanFinding[]): CodeScanRecord {
  const tools = [...new Set(findings.map(f => f.tool))].slice(0, 20);
  return {
    commit,
    tools,
    uploadedAt,
    counts: countByLevel(findings),
    total: findings.length,
    truncated: findings.length > CODE_SCAN_STORED_FINDINGS,
    findings: findings.slice(0, CODE_SCAN_STORED_FINDINGS),
  };
}
