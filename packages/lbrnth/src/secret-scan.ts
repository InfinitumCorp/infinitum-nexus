import { createHash } from "node:crypto";

/**
 * Secret scanning for pushed content (Labyrinth item 8).
 *
 * Detectors are fixed, well-known token formats plus one generic credential
 * assignment rule. A finding never carries the matched secret: the preview is a
 * redaction marker and the fingerprint is a SHA-512 prefix of the value, so an
 * allowlist can refer to a finding without the secret being stored anywhere.
 */

export type SecretRuleId =
  | "github-token"
  | "github-fine-grained-token"
  | "aws-access-key-id"
  | "private-key"
  | "slack-token"
  | "stripe-secret-key"
  | "google-api-key"
  | "npm-token"
  | "generic-credential-assignment";

export interface SecretRule {
  readonly id: SecretRuleId;
  readonly label: string;
  readonly pattern: RegExp;
  /** Capture group index holding the secret value; 0 means the whole match. */
  readonly valueGroup: number;
}

export const SECRET_RULES: readonly SecretRule[] = [
  { id: "github-token", label: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g, valueGroup: 0 },
  { id: "github-fine-grained-token", label: "GitHub fine-grained token", pattern: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g, valueGroup: 0 },
  { id: "aws-access-key-id", label: "AWS access key ID", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, valueGroup: 0 },
  {
    id: "private-key",
    label: "Private key block",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/g,
    valueGroup: 0,
  },
  { id: "slack-token", label: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, valueGroup: 0 },
  { id: "stripe-secret-key", label: "Stripe live secret key", pattern: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/g, valueGroup: 0 },
  { id: "google-api-key", label: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, valueGroup: 0 },
  { id: "npm-token", label: "npm access token", pattern: /\bnpm_[A-Za-z0-9]{36}\b/g, valueGroup: 0 },
  {
    id: "generic-credential-assignment",
    label: "Credential assignment",
    pattern: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*["']?([^\s"'`;,]{12,})/gi,
    valueGroup: 1,
  },
];

export interface SecretFinding {
  readonly ruleId: SecretRuleId;
  readonly label: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  /** Always a redaction marker. The matched value is never copied into a finding. */
  readonly preview: string;
  /** First 32 hex chars of SHA-512 over the matched value, for allowlists and dedupe. */
  readonly fingerprint: string;
}

export interface ScannedFile {
  readonly path: string;
  readonly content: string | Uint8Array;
}

export interface SecretScanOptions {
  /** Files larger than this are reported as skipped, not silently passed. */
  readonly maxFileBytes?: number;
  /** Fingerprints that were reviewed and accepted. */
  readonly allowFingerprints?: ReadonlySet<string>;
}

export interface SecretScanResult {
  readonly findings: readonly SecretFinding[];
  readonly skipped: readonly { path: string; reason: "binary" | "too-large" }[];
}

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: false });

export function secretFingerprint(value: string): string {
  return createHash("sha512").update(value, "utf8").digest("hex").slice(0, 32);
}

function lineAndColumn(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: index - lineStart + 1 };
}

/** Scans one text document. Pure: no I/O, no secret text in the output. */
export function scanText(path: string, text: string, options: SecretScanOptions = {}): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const rule of SECRET_RULES) {
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
    for (const match of text.matchAll(pattern)) {
      const value = rule.valueGroup === 0 ? match[0] : (match[rule.valueGroup] ?? "");
      if (value === "") continue;
      const fingerprint = secretFingerprint(value);
      if (options.allowFingerprints?.has(fingerprint)) continue;
      const valueOffset = rule.valueGroup === 0 ? match.index ?? 0 : (match.index ?? 0) + match[0].indexOf(value);
      const { line, column } = lineAndColumn(text, valueOffset);
      findings.push({
        ruleId: rule.id,
        label: rule.label,
        path,
        line,
        column,
        preview: `[redacted ${rule.id}]`,
        fingerprint,
      });
    }
  }
  return findings.sort((a, b) => a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId));
}

function isBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8000);
  for (let i = 0; i < limit; i += 1) if (bytes[i] === 0) return true;
  return false;
}

/** Scans a set of files, skipping binary and oversized content with an explicit reason. */
export function scanFiles(files: readonly ScannedFile[], options: SecretScanOptions = {}): SecretScanResult {
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const findings: SecretFinding[] = [];
  const skipped: { path: string; reason: "binary" | "too-large" }[] = [];
  for (const file of files) {
    const bytes = typeof file.content === "string" ? new TextEncoder().encode(file.content) : file.content;
    if (bytes.length > maxBytes) {
      skipped.push({ path: file.path, reason: "too-large" });
      continue;
    }
    if (isBinary(bytes)) {
      skipped.push({ path: file.path, reason: "binary" });
      continue;
    }
    const text = typeof file.content === "string" ? file.content : decoder.decode(bytes);
    findings.push(...scanText(file.path, text, options));
  }
  return { findings, skipped };
}

export class SecretPushBlockedError extends Error {
  readonly findings: readonly SecretFinding[];
  readonly tooLarge: readonly string[];
  constructor(findings: readonly SecretFinding[], tooLarge: readonly string[]) {
    const parts: string[] = [];
    if (findings.length > 0) parts.push(`${findings.length} secret finding(s): ${findings.map(f => `${f.path}:${f.line} (${f.label})`).join(", ")}`);
    if (tooLarge.length > 0) parts.push(`${tooLarge.length} file(s) too large to scan: ${tooLarge.join(", ")}`);
    super(`Push blocked. ${parts.join("; ")}. Remove the value or add its fingerprint to the reviewed allowlist.`);
    this.name = "SecretPushBlockedError";
    this.findings = findings;
    this.tooLarge = tooLarge;
  }
}

/**
 * Push gate: any finding blocks the push, and so does a file too large to scan
 * (it cannot be passed unchecked). Binary files are reported as skipped and do not
 * block, because they cannot carry the text credential formats scanned here.
 * Throws `SecretPushBlockedError`; the message carries paths and labels, never values.
 */
export function assertPushClean(files: readonly ScannedFile[], options: SecretScanOptions = {}): { skippedBinary: string[] } {
  const result = scanFiles(files, options);
  const tooLarge = result.skipped.filter(s => s.reason === "too-large").map(s => s.path);
  if (result.findings.length > 0 || tooLarge.length > 0) throw new SecretPushBlockedError(result.findings, tooLarge);
  return { skippedBinary: result.skipped.filter(s => s.reason === "binary").map(s => s.path) };
}
