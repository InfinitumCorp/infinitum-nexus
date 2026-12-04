/**
 * Organization-wide code search (Labyrinth search). Searches the default branch of every repository in ONE
 * organization. The caller passes only that organization's repositories, so nothing from another tenant can
 * appear in results, counts or timing-visible paths.
 *
 * Literal, case-insensitive matching only (no regular expressions, so a query cannot stall the host). Binary,
 * NUL-containing, non-UTF-8 and over-1-MiB files are counted in `skipped`. The scan has hard budgets; when one
 * is hit, the result says `truncated` and nothing further is read.
 */
import type { Repository } from "./model.ts";

export const CODE_SEARCH_DEFAULT_BRANCH = "main";
export const CODE_SEARCH_MAX_MATCHES = 200;
export const CODE_SEARCH_MAX_FILES = 20000;
export const CODE_SEARCH_MAX_BYTES = 64 * 1024 * 1024;
export const CODE_SEARCH_LINE_CHARS = 240;
export const CODE_SEARCH_FILE_BYTES = 1024 * 1024;
export const CODE_SEARCH_QUERY_MAX = 200;

export interface CodeSearchMatch {
  repo: { id: string; name: string };
  path: string;
  line: number;
  text: string;
}

export interface CodeSearchResult {
  matches: CodeSearchMatch[];
  truncated: boolean;
  skipped: number;
  /** Repositories whose default branch was read. */
  repositoriesSearched: number;
  /** Repositories with no default-branch head (empty or branch missing). */
  repositoriesSkipped: number;
}

/** The reason a query is refused, or null when it is usable. The service maps a reason to `invalid`. */
export function codeSearchQueryError(query: unknown): string | null {
  if (typeof query !== "string" || query.length < 1 || query.length > CODE_SEARCH_QUERY_MAX || query.includes("\n") || query.includes("\0")) {
    return `Search text must be 1-${CODE_SEARCH_QUERY_MAX} characters on one line`;
  }
  return null;
}

function byName(a: Repository, b: Repository): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Search the default branch of each repository, in name order. `repositories` must already be the caller's
 * organization's repositories; this function never looks anywhere else.
 */
export function searchDefaultBranches(repositories: readonly Repository[], query: string, limit: number): CodeSearchResult {
  const needle = query.toLowerCase();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const matches: CodeSearchMatch[] = [];
  let skipped = 0, files = 0, bytes = 0, searched = 0, noHead = 0, truncated = false;

  repos: for (const repo of [...repositories].sort(byName)) {
    const head = repo.branches[CODE_SEARCH_DEFAULT_BRANCH] ?? null;
    const commit = head ? repo.commits.find(c => c.id === head) : undefined;
    if (!commit) { noHead++; continue; }
    searched++;
    for (const path of Object.keys(commit.tree).sort()) {
      if (files >= CODE_SEARCH_MAX_FILES || bytes >= CODE_SEARCH_MAX_BYTES) { truncated = true; break repos; }
      files++;
      const object = repo.objects[commit.tree[path]];
      if (object === undefined) { skipped++; continue; }
      const raw = Buffer.from(object, "base64");
      bytes += raw.length;
      let body: string;
      try {
        if (raw.length > CODE_SEARCH_FILE_BYTES || raw.includes(0)) throw new Error("skip");
        body = decoder.decode(raw);
      } catch {
        skipped++;
        continue;
      }
      const lines = body.split(/\r\n|\n|\r/);
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(needle)) continue;
        if (matches.length >= limit) { truncated = true; break repos; }
        matches.push({ repo: { id: repo.id, name: repo.name }, path, line: i + 1, text: lines[i].slice(0, CODE_SEARCH_LINE_CHARS) });
      }
    }
  }
  return { matches, truncated, skipped, repositoriesSearched: searched, repositoriesSkipped: noHead };
}
