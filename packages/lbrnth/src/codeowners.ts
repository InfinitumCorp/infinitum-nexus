import { LabyrinthError } from "./model.ts";

/**
 * CODEOWNERS for Labyrinth pull requests. Pure helpers with no state: the service reads the file from the base branch,
 * computes the changed paths of a pull request, and asks these functions which owners a path needs.
 *
 * Syntax follows GitHub's CODEOWNERS (gitignore-style patterns; the last matching line wins):
 *   - `#` starts a comment; blank lines are ignored.
 *   - A pattern with no `/` (other than a trailing one) matches at any depth; a leading `/` or any inner `/` anchors it
 *     to the repository root.
 *   - `*` matches within one path segment, `?` one character, `**` any number of segments.
 *   - A pattern matches the path itself and everything beneath it, so `docs/` or `docs/*` covers `docs/a/b.md`.
 *   - Owners follow the pattern, as `@name`, `@org/team` or an email. Negated patterns (`!`) are not supported and are skipped.
 *
 * Owner identities: Labyrinth approvals are recorded by Cumulus ID client id. An owner `@<cid>` (or the bare client id)
 * is satisfied by an approval from that client. Team or email owners never match a client id, so a path that names only
 * such owners blocks the merge until the file names a client id. That keeps the gate closed by default.
 */

// Dot-directories (.github/, .labyrinth/) are not valid Labyrinth paths yet (validName); see PROGRESS.md.
export const CODEOWNERS_PATHS = ["CODEOWNERS", "docs/CODEOWNERS"] as const;
export const CODEOWNERS_MAX_BYTES = 256 * 1024;
export const CODEOWNERS_MAX_RULES = 2000;
export const CODEOWNERS_MAX_OWNERS = 50;

export interface CodeOwnerRule {
  /** The pattern as written, without the leading slash. */
  pattern: string;
  /** Owners as written, without a leading `@`, in file order. */
  owners: string[];
  matcher: RegExp;
}

const fail = (code: LabyrinthError["code"], message: string): never => { throw new LabyrinthError(code, message); };

const OWNER = /^@?[A-Za-z0-9](?:[A-Za-z0-9._+\-/@]{0,98})$/;

/** Translates one gitignore-style pattern into an anchored regular expression over repository paths. */
export function patternMatcher(raw: string): RegExp {
  let body = raw;
  const anchored = body.startsWith("/") || body.replace(/\/$/, "").includes("/");
  body = body.replace(/^\//, "").replace(/\/$/, "");
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "*" && body[i + 1] === "*") {
      // `**/` matches zero or more segments; a bare `**` matches anything.
      if (body[i + 2] === "/") { out += "(?:.*/)?"; i += 2; } else { out += ".*"; i += 1; }
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[\\^$.+()[\]{}|]/g, "\\$&");
  }
  const prefix = anchored ? "^" : "(?:^|.*/)";
  return new RegExp(`${prefix}${out}(?:/.*)?$`);
}

/** Parses a CODEOWNERS file. Malformed owners fail the whole file, so a typo cannot silently drop a rule. */
export function parseCodeOwners(text: string): CodeOwnerRule[] {
  if (typeof text !== "string") fail("invalid", "CODEOWNERS must be text");
  if (Buffer.byteLength(text, "utf8") > CODEOWNERS_MAX_BYTES) fail("invalid", "CODEOWNERS is larger than 256 KiB");
  const rules: CodeOwnerRule[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const [pattern, ...rest] = trimmed.split(/\s+/);
    if (pattern.startsWith("!")) continue;
    // Owners after the pattern; a trailing `# comment` ends the line.
    const owners: string[] = [];
    for (const token of rest) {
      if (token.startsWith("#")) break;
      if (!OWNER.test(token)) fail("invalid", `CODEOWNERS owner "${token.slice(0, 120)}" is not a valid name`);
      owners.push(token.replace(/^@/, ""));
    }
    if (owners.length > CODEOWNERS_MAX_OWNERS) fail("invalid", "A CODEOWNERS line names too many owners");
    if (pattern.includes("..") || pattern.includes("\0")) fail("invalid", "CODEOWNERS pattern is not allowed");
    rules.push({ pattern: pattern.replace(/^\//, ""), owners, matcher: patternMatcher(pattern) });
    if (rules.length > CODEOWNERS_MAX_RULES) fail("invalid", "CODEOWNERS has too many rules");
  }
  return rules;
}

/** Owners the last matching rule names for a path, or none when no rule matches. */
export function ownersForPath(rules: CodeOwnerRule[], path: string): string[] {
  for (let i = rules.length - 1; i >= 0; i--) {
    if (rules[i].matcher.test(path)) return rules[i].owners;
  }
  return [];
}

/** Paths whose blob differs between two trees (added, removed or changed), sorted. */
export function changedPaths(before: Record<string, string>, after: Record<string, string>): string[] {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...paths].filter(p => before[p] !== after[p]).sort();
}

const norm = (owner: string): string => owner.replace(/^@/, "").toLowerCase();

export interface CodeOwnerGap { path: string; owners: string[] }

/**
 * Paths whose code owners have not approved. `approvers` is the set of client ids whose latest review is an approval
 * (the author is never counted). A path with owners is satisfied by one approval from any of them.
 */
export function codeOwnerGaps(rules: CodeOwnerRule[], changed: string[], approvers: Iterable<string>): CodeOwnerGap[] {
  const approved = new Set([...approvers].map(norm));
  const gaps: CodeOwnerGap[] = [];
  for (const path of changed) {
    const owners = ownersForPath(rules, path);
    if (owners.length === 0) continue;
    if (!owners.some(o => approved.has(norm(o)))) gaps.push({ path, owners: [...owners] });
  }
  return gaps;
}

/**
 * Gaps when rules come from several namespaces. `sources` maps a namespace prefix ("" for the repository root, or
 * `products/<product>/`) to its parsed file. Each changed path uses the file of its longest matching namespace, with the
 * pattern matched relative to that namespace, so HTTP product artifacts are owned by their own CODEOWNERS.
 */
export function codeOwnerGapsForNamespaces(sources: Map<string, CodeOwnerRule[]>, changed: string[], approvers: Iterable<string>): CodeOwnerGap[] {
  const approved = new Set([...approvers].map(norm));
  const gaps: CodeOwnerGap[] = [];
  for (const path of changed) {
    let key: string | null = null;
    for (const k of sources.keys()) {
      if ((k === "" || path.startsWith(k)) && (key === null || k.length > key.length)) key = k;
    }
    if (key === null) continue;
    const owners = ownersForPath(sources.get(key)!, path.slice(key.length));
    if (owners.length === 0) continue;
    if (!owners.some(o => approved.has(norm(o)))) gaps.push({ path, owners: [...owners] });
  }
  return gaps;
}
