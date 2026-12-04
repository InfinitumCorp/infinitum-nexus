import { DEFAULT_LIMITS } from "./limits.ts";
import type { LabyrinthLimits } from "./limits.ts";
import { randomUUID } from "node:crypto";
import { assertExactOrigin, cumulusCorsHeaders, cumulusDomains, exactCorsOrigin } from "@infinitum/cid";
import { LabyrinthError, MemoryStorage } from "./model.ts";
import type { Visibility } from "./model.ts";
import { checkAssignees, checkIssueBody, checkIssueTitle, checkLabelColor, checkLabelList, checkLabelName, checkMilestoneTitle, closingIssueNumbers, issueMentions, LABEL_PER_REPOSITORY_MAX, MILESTONES_PER_REPOSITORY_MAX } from "./issues.ts";
import type { Issue, IssueCloseReason, IssueState, Label, Milestone, PullRequest, PullRequestState, PullMergeMethod, PullReview, ReviewState, CherryPickInput, CherryPickResult, Commit, CommitInput, LabyrinthOptions, MergeInput, MergeResolution, MergeResult, Organization, RenameInput, RenameResult, RestoreInput, RestoreResult, RevertInput, RevertResult, Repository, Role, Scope } from "./model.ts";
import { checkWikiBody, checkWikiSlug, checkWikiTitle, slugForTitle, trimHistory, WIKI_PAGES_PER_REPOSITORY_MAX } from "./wiki.ts";
import type { WikiPage } from "./model.ts";
import { auditHash, commitHash, hashBytes, validName, validPath, verifyAudit } from "./integrity.ts";
import { changedPaths, CODEOWNERS_PATHS, codeOwnerGapsForNamespaces, parseCodeOwners } from "./codeowners.ts";
import type { CodeOwnerGap } from "./codeowners.ts";
import { blameText, mergeText, unifiedPatch } from "./textmerge.ts";
import { zipStore } from "./zip.ts";
import type { GitRef, GitRefs, GitService } from "./git-protocol.ts";
/** Total patch text one diff may return; later files get `patch: null`. */
const LINE_BREAK = /\r?\n/;
const PATCH_BUDGET = 1024 * 1024;
/** Search ceilings: matches returned, characters kept per matching line, and bytes of one file scanned. */
const COMPARE_MAX_COMMITS = 200, SEARCH_MAX_MATCHES = 200, SEARCH_LINE_CHARS = 240, SEARCH_FILE_BYTES = 1024 * 1024;
export type SearchMatch = { path: string; line: number; text: string };
export type SearchResult = { matches: SearchMatch[]; truncated: boolean; skipped: number };
export type CompareResult = { base: string | null; head: string | null; mergeBase: string | null; ahead: Commit[]; aheadTotal: number; behind: number; truncated: boolean };
export type BlameResult = { commits: Pick<Commit, "id" | "message" | "at">[]; lines: { commit: number; text: string }[] };
/** Largest archive one call builds: files and bytes of stored content. */
const ARCHIVE_MAX_FILES = 5000, ARCHIVE_MAX_BYTES = 16 * 1024 * 1024;
export type ArchiveResult = { files: number; bytes: number; zip: Uint8Array };
const fail = (code: LabyrinthError["code"], message: string): never => { throw new LabyrinthError(code, message); };
const roles: Role[] = ["owner", "admin", "writer", "reader"];
const visibilities: Visibility[] = ["private", "internal", "public"];
const own = (record: object, key: string) => Object.hasOwn(record, key);
/** A file cannot also be a directory, even if intervening sorted names exist. */
const checkTree = (tree: Record<string, string>) => {
  for (const path of Object.keys(tree)) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) if (own(tree, parts.slice(0, i).join("/"))) fail("invalid", "File/directory collision");
  }
};
/** Every commit reachable from `id` through both parents, including `id`. */
/** Nearest commit reachable from `head` that is also in `baseAncestors` (breadth first), or null when none. */
const mergeBaseOf = (byId: Map<string, Commit>, head: string, baseAncestors: Set<string>): string | null => {
  const queue = [head]; const seen = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (seen.has(id)) continue;
    seen.add(id);
    if (baseAncestors.has(id)) return id;
    const c = byId.get(id);
    if (!c) continue;
    if (c.parent) queue.push(c.parent);
    if (c.merged) queue.push(c.merged);
  }
  return null;
};

const ancestry = (byId: Map<string, Commit>, id: string | null): Set<string> => {
  const seen = new Set<string>(); const queue = id ? [id] : [];
  while (queue.length) {
    const next = queue.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    const c = byId.get(next)!;
    if (c.parent) queue.push(c.parent);
    if (c.merged) queue.push(c.merged);
  }
  return seen;
};
/** Nearest common ancestor of `a` and `b` (breadth-first from `a`), or null for unrelated histories. */
const mergeBase = (byId: Map<string, Commit>, a: string, b: string): string | null => {
  const other = ancestry(byId, b); const seen = new Set<string>(); const queue = [a];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (seen.has(id)) continue;
    seen.add(id);
    if (other.has(id)) return id;
    const c = byId.get(id)!;
    if (c.parent) queue.push(c.parent);
    if (c.merged) queue.push(c.merged);
  }
  return null;
};
const approved = (value: unknown): boolean => {
  // Never authorize from an unresolved async authority; also avoid an unhandled rejection.
  if (value instanceof Promise) void value.catch(() => {});
  return value === true;
};

/** Trusted server-side SDK. Never expose this object, its callbacks or storage to a browser. */
export class Labyrinth {
  readonly #opts: LabyrinthOptions;
  readonly #storage;
  #orgs: Organization[];
  readonly #limits: LabyrinthLimits;
  readonly #corsOrigins: readonly string[];
  readonly #rates = new Map<string, { at: number; count: number }>();
  constructor(options: LabyrinthOptions) {
    this.#opts = options;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
    const configured = options.corsOrigins ?? cumulusDomains().corsOrigins;
    this.#corsOrigins = configured.map((origin) => {
      try {
        return assertExactOrigin(origin);
      } catch (err) {
        return fail("invalid", err instanceof Error ? err.message : "Invalid CORS origin");
      }
    });
    for (const key of Object.keys(DEFAULT_LIMITS) as (keyof LabyrinthLimits)[]) {
      const value = this.#limits[key];
      if (!Number.isSafeInteger(value) || value < 1 || value > DEFAULT_LIMITS[key]) fail("invalid", "Invalid Labyrinth capacity limit");
    }
    this.#storage = options.storage ?? new MemoryStorage();
    this.#orgs = this.#storage.load();
    this.#checkCapacity(this.#orgs);
    for (const org of this.#orgs) {
      if (!verifyAudit(org.audit)) fail("integrity", "Invalid audit chain");
      for (const repo of org.repositories) {
        for (const [id, bytes] of Object.entries(repo.objects)) {
          if (hashBytes(Buffer.from(bytes, "base64")) !== id) fail("integrity", "Invalid object hash");
        }
        const seen = new Set<string>();
        for (const c of repo.commits) {
          if (c.id !== commitHash(c) || (c.parent !== null && !seen.has(c.parent)) || (c.merged !== undefined && (c.parent === null || !seen.has(c.merged))) || Object.values(c.tree).some(h => !own(repo.objects, h))) fail("integrity", "Invalid commit");
          seen.add(c.id);
        }
        if ([...Object.values(repo.branches), ...Object.values(repo.tags)].some(id => id !== null && !seen.has(id))) fail("integrity", "Invalid ref");
      }
    }
  }
  #at() { return (this.#opts.clock?.() ?? new Date()).toISOString(); }
  /** Allowlisted origin for a browser call, or null. Never "*". */
  corsAllowOrigin(requestOrigin: string | undefined): string | null {
    return exactCorsOrigin(requestOrigin, this.#corsOrigins);
  }
  /** CORS headers for a host exposing Labyrinth. Allow-Origin is set only for an exact match. */
  corsHeaders(requestOrigin: string | undefined): Record<string, string> {
    return cumulusCorsHeaders(requestOrigin, this.#corsOrigins);
  }
  #gate(cid: string, orgId: string, scope: Scope) {
    if (!approved(this.#opts.entitled(orgId, "LBRNTH")) || !approved(this.#opts.can(cid, "LBRNTH", scope))) fail("forbidden", "Labyrinth access denied");
  }
  #authorize(cid: string, orgId: string, scope: Scope): Organization {
    this.#gate(cid, orgId, scope);
    const org = this.#orgs.find(o => o.id === orgId);
    const member = org?.members.find(m => m.cid === cid);
    // Same response for missing org and non-member: no cross-client enumeration.
    if (!org || !member) return fail("forbidden", "Labyrinth access denied");
    if (scope === "repo:admin" && !["owner", "admin"].includes(member.role)) fail("forbidden", "Administrator required");
    if (scope === "repo:write" && member.role === "reader") fail("forbidden", "Writer required");
    const now = (this.#opts.clock?.() ?? new Date()).getTime();
    const rate = this.#rates.get(orgId);
    if (!rate || now - rate.at >= 60000) this.#rates.set(orgId, { at: now, count: 1 });
    else {
      if (rate.count >= this.#limits.operationsPerMinute) fail("capacity", "Organization request budget exhausted; retry after one minute");
      rate.count++;
    }
    return org;
  }
  #checkCapacity(orgs: Organization[]) {
    if (orgs.length > this.#limits.organizations) fail("capacity", "Organization capacity exceeded");
    let total = 0;
    for (const org of orgs) {
      if (org.repositories.length > this.#limits.repositoriesPerOrg || org.members.length > this.#limits.membersPerOrg || org.audit.length > this.#limits.auditEntriesPerOrg) fail("capacity", "Client organization capacity exceeded");
      for (const repo of org.repositories) {
        if (repo.commits.length > this.#limits.commitsPerRepository || Object.keys(repo.branches).length + Object.keys(repo.tags).length > this.#limits.refsPerRepository || repo.commits.some(c => Object.keys(c.tree).length > this.#limits.pathsPerCommit)) fail("capacity", "Repository capacity exceeded");
      }
      const size = Buffer.byteLength(JSON.stringify(org)); total += size;
      if (size > this.#limits.orgBytes || total > this.#limits.totalBytes) fail("capacity", "Labyrinth snapshot byte budget exceeded");
    }
  }
  #audit(org: Organization, actor: string, action: string, repoId?: string) {
    const e = { sequence: org.audit.length + 1, actor, action, repoId, at: this.#at(), previous: org.audit.at(-1)?.hash ?? null };
    org.audit.push({ ...e, hash: auditHash(e) });
  }
  #save(org: Organization) {
    const next = this.#orgs.filter(o => o.id !== org.id).concat(org);
    this.#checkCapacity(next);
    this.#storage.save(next); // no in-memory publication if persistence fails
    this.#orgs = next;
  }
  #run<T>(cid: string, orgId: string, scope: Scope, action: string, fn: (org: Organization) => T, repoId?: string, preflight?: () => void): T {
    const authorized = this.#authorize(cid, orgId, scope);
    preflight?.();
    const org = structuredClone(authorized);
    const result = fn(org);
    this.#audit(org, cid, action, repoId);
    this.#save(org);
    return structuredClone(result);
  }
  /**
   * Refs for a git smart-HTTP advertisement. Upload needs repo:read; receive needs repo:write.
   * The default branch is `main` when it exists. Every call is audited like other reads.
   */
  gitRefs(cid: string, orgId: string, repoId: string, service: GitService): GitRefs {
    const scope: Scope = service === "git-receive-pack" ? "repo:write" : "repo:read";
    return this.#run(cid, orgId, scope, `git.refs:${service}`, org => {
      const repo = this.#repo(org, repoId);
      const refs: GitRef[] = [];
      for (const [name, id] of Object.entries(repo.branches)) if (id) refs.push({ name: `refs/heads/${name}`, id });
      for (const [name, id] of Object.entries(repo.tags)) refs.push({ name: `refs/tags/${name}`, id });
      refs.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return { head: repo.branches.main ? "main" : null, refs };
    }, repoId);
  }
  #repo(org: Organization, repoId: string) { return org.repositories.find(r => r.id === repoId) ?? fail("not_found", "Repository not found"); }
  #commit(repo: Repository, id: string) { return repo.commits.find(c => c.id === id) ?? fail("not_found", "Commit not found"); }
  #summary(repo: Repository) {
    return {
      id: repo.id, name: repo.name, visibility: repo.visibility, createdAt: repo.createdAt, branches: repo.branches, tags: repo.tags,
      protectedBranches: [...(repo.protectedBranches ?? [])], forkOf: repo.forkOf ?? null,
      starCount: repo.stars?.length ?? 0, watcherCount: repo.watchers?.length ?? 0,
    };
  }
  createOrganization(cid: string, orgId: string, name: string) {
    this.#gate(cid, orgId, "repo:admin");
    if (!approved(this.#opts.canProvision(cid, orgId))) fail("forbidden", "Organization provision denied");
    validName(orgId);
    if (typeof name !== "string" || !name.trim() || name.length > 120) fail("invalid", "Organization name required");
    if (this.#orgs.some(o => o.id === orgId)) fail("conflict", "Organization already provisioned");
    const org: Organization = { id: orgId, name, members: [{ cid, role: "owner" }], repositories: [], audit: [] };
    this.#audit(org, cid, "organization.create"); this.#save(org);
    return { id: org.id, name: org.name };
  }
  members(cid: string, orgId: string) {
    return this.#run(cid, orgId, "repo:read", "members.read", o => o.members);
  }
  setMember(cid: string, orgId: string, memberCid: string, role: Role | null) {
    return this.#run(cid, orgId, "repo:admin", `member.${role === null ? "remove" : "set"}:${memberCid}:${role ?? "none"}`, org => {
      if (typeof memberCid !== "string" || !memberCid || memberCid.length > 200 || (role !== null && !roles.includes(role))) fail("invalid", "Invalid membership");
      const actor = org.members.find(m => m.cid === cid)!;
      const current = org.members.find(m => m.cid === memberCid);
      if ((role === "owner" || current?.role === "owner") && actor.role !== "owner") fail("forbidden", "Owner required");
      if (current?.role === "owner" && role !== "owner" && org.members.filter(m => m.role === "owner").length === 1) fail("conflict", "Keep at least one owner");
      org.members = org.members.filter(m => m.cid !== memberCid);
      if (role) org.members.push({ cid: memberCid, role });
    });
  }
  createRepository(cid: string, orgId: string, name: string) {
    return this.#run(cid, orgId, "repo:write", "repository.create", org => {
      validName(name);
      if (org.repositories.some(r => r.name === name)) fail("conflict", "Repository name exists");
      const repo: Repository = { id: randomUUID(), name, visibility: "private", createdAt: this.#at(), branches: { main: null }, tags: {}, commits: [], objects: {} };
      org.repositories.push(repo);
      return this.#summary(repo);
    });
  }
  /**
   * Set a repository's visibility (administrators). Only `private`, `internal` or `public` are accepted, and a repository
   * already at that value is refused so the audit log records real changes only. The change is audited.
   */
  setRepositoryVisibility(cid: string, orgId: string, repoId: string, visibility: string) {
    return this.#run(cid, orgId, "repo:admin", `repository.visibility:${String(visibility)}`, org => {
      if (!visibilities.includes(visibility as Visibility)) fail("invalid", "Visibility must be private, internal or public");
      const repo = this.#repo(org, repoId);
      if (repo.visibility === visibility) fail("invalid", "The repository already has that visibility");
      repo.visibility = visibility as Visibility;
      return this.#summary(repo);
    }, repoId);
  }
  /** Rename a repository (administrators). The new name must be free in the organization; ids, versions and tags are unchanged. */
  renameRepository(cid: string, orgId: string, repoId: string, name: string) {
    return this.#run(cid, orgId, "repo:admin", "repository.rename", org => {
      validName(name); const repo = this.#repo(org, repoId);
      if (repo.name === name) fail("invalid", "The new name is the same as the old one");
      if (org.repositories.some(r => r.name === name)) fail("conflict", "Repository name exists");
      repo.name = name;
      return this.#summary(repo);
    }, repoId);
  }
  /**
   * Permanently delete a repository with all its versions, branches, tags and stored objects (administrators).
   * `confirmName` must equal the repository's current name, so a stale or mistaken call deletes nothing. The audit log
   * keeps the deletion entry. Deleting is the only way to free the repository's storage.
   */
  deleteRepository(cid: string, orgId: string, repoId: string, confirmName: string) {
    return this.#run(cid, orgId, "repo:admin", "repository.delete", org => {
      const repo = this.#repo(org, repoId);
      if (typeof confirmName !== "string" || repo.name !== confirmName) fail("conflict", "Repository name confirmation does not match");
      org.repositories = org.repositories.filter(r => r.id !== repoId);
    }, repoId);
  }
  /**
   * Fork a repository inside the same organization (writers). The fork copies the commits, objects, branches and tags,
   * but not pull requests, issues, labels, milestones, stars, watchers or protection, and it starts private. Forks never
   * cross organizations: copying one client's data into another namespace is refused by design.
   */
  forkRepository(cid: string, orgId: string, repoId: string, name: string) {
    return this.#run(cid, orgId, "repo:write", "repository.fork", org => {
      validName(name);
      const source = this.#repo(org, repoId);
      if (org.repositories.some(r => r.name === name)) fail("conflict", "Repository name exists");
      const fork: Repository = {
        id: randomUUID(), name, visibility: "private", createdAt: this.#at(), forkOf: source.id,
        branches: structuredClone(source.branches), tags: structuredClone(source.tags),
        commits: structuredClone(source.commits), objects: structuredClone(source.objects),
      };
      org.repositories.push(fork);
      return this.#summary(fork);
    }, repoId);
  }
  /** Star or unstar a repository (any member who can read it). Idempotent: the state is returned unchanged when already set. */
  setStar(cid: string, orgId: string, repoId: string, starred: boolean) {
    return this.#run(cid, orgId, "repo:read", `repository.${starred ? "star" : "unstar"}`, org => {
      const repo = this.#repo(org, repoId);
      const list = new Set(repo.stars ?? []);
      if (starred) list.add(cid); else list.delete(cid);
      repo.stars = [...list].sort();
      return { starred, starCount: repo.stars.length };
    }, repoId);
  }
  /** Watch or stop watching a repository (any member who can read it). Idempotent. */
  setWatch(cid: string, orgId: string, repoId: string, watching: boolean) {
    return this.#run(cid, orgId, "repo:read", `repository.${watching ? "watch" : "unwatch"}`, org => {
      const repo = this.#repo(org, repoId);
      const list = new Set(repo.watchers ?? []);
      if (watching) list.add(cid); else list.delete(cid);
      repo.watchers = [...list].sort();
      return { watching, watcherCount: repo.watchers.length };
    }, repoId);
  }
  repositories(cid: string, orgId: string) {
    return this.#run(cid, orgId, "repo:read", "repositories.read", org => org.repositories.map(r => this.#summary(r)));
  }
  #preflightCommit(input: CommitInput): void {
    // Called after authorization, before snapshot cloning or allocating content buffers.
    if (!input || typeof input !== "object" || !input.changes || typeof input.changes !== "object" || Array.isArray(input.changes)) fail("invalid", "Commit changes must be a path map");
    let count = 0; let bytes = 0;
    for (const path in input.changes) {
      if (!own(input.changes, path)) continue;
      if (++count > 1000) fail("invalid", "Commit needs 1–1000 path changes");
      validPath(path);
      const value = input.changes[path];
      if (value === null) continue;
      if (typeof value !== "string" && !(value instanceof Uint8Array)) fail("invalid", "Content must be text or bytes");
      bytes += typeof value === "string" ? Buffer.byteLength(value) : value.byteLength;
      if (bytes > 10 * 1024 * 1024) fail("invalid", "Commit exceeds 10 MiB");
    }
  }
  commit(cid: string, orgId: string, repoId: string, input: CommitInput): Commit {
    return this.#run(cid, orgId, "repo:write", "commit.create", org => {
      const repo = this.#repo(org, repoId); validName(input.branch);
      if (!own(repo.branches, input.branch)) fail("not_found", "Branch not found");
      const parent = repo.branches[input.branch];
      if (repo.protectedBranches?.includes(input.branch)) fail("forbidden", "Protected branch: change it by merging another branch");
      if (input.expectedHead !== parent) fail("conflict", "Branch head changed; reload before committing");
      if (typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000) fail("invalid", "Commit message required (up to 4000 characters)");
      const tree: Record<string, string> = parent ? { ...this.#commit(repo, parent).tree } : {};
      const entries = Object.entries(input.changes);
      if (entries.length === 0 || entries.length > 1000) fail("invalid", "Commit needs 1–1000 path changes");
      let total = 0;
      for (const [path, value] of entries) {
        validPath(path);
        if (value === null) { delete tree[path]; continue; }
        if (typeof value !== "string" && !(value instanceof Uint8Array)) fail("invalid", "Content must be text or bytes");
        const bytes = Buffer.from(value); total += bytes.length;
        if (total > 10 * 1024 * 1024) fail("invalid", "Commit exceeds 10 MiB");
        const id = hashBytes(bytes); repo.objects[id] = bytes.toString("base64"); tree[path] = id;
      }
      checkTree(tree);
      const data = { parent, tree, author: cid, message: input.message, at: this.#at() };
      const commit = { ...data, id: commitHash(data) };
      if (!repo.commits.some(c => c.id === commit.id)) repo.commits.push(commit);
      repo.branches[input.branch] = commit.id;
      return commit;
    }, repoId, () => this.#preflightCommit(input));
  }
  /**
   * Move a file, or every file under a folder, to a new path in one commit. Contents are not rewritten, so history
   * of the bytes is intact. Refused when the branch is protected, the source is missing, the destination (or anything
   * under it) already exists, or a folder would move into itself. At most 1000 paths move at once.
   */
  rename(cid: string, orgId: string, repoId: string, input: RenameInput): RenameResult {
    return this.#run(cid, orgId, "repo:write", `rename:${String(input?.branch)}`, (org): RenameResult => {
      if (!input || typeof input !== "object") fail("invalid", "Rename input required");
      validName(input.branch); validPath(input.from); validPath(input.to);
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, input.branch)) fail("not_found", "Branch not found");
      if (repo.protectedBranches?.includes(input.branch)) fail("forbidden", "Protected branch: change it by merging another branch");
      const parent = repo.branches[input.branch];
      if (input.expectedHead !== parent) fail("conflict", "Branch head changed; reload before renaming");
      const { from, to } = input;
      if (from === to) fail("invalid", "Source and destination are the same");
      if (to.startsWith(`${from}/`)) fail("invalid", "A folder cannot move into itself");
      const message = input.message === undefined ? `Rename ${from.slice(0, 200)} to ${to.slice(0, 200)}` : input.message;
      if (typeof message !== "string" || !message.trim() || message.length > 4000) fail("invalid", "Rename message required (up to 4000 characters)");
      const tree: Record<string, string> = parent ? { ...this.#commit(repo, parent).tree } : {};
      const sources = Object.keys(tree).filter(p => p === from || p.startsWith(`${from}/`));
      if (!sources.length) fail("not_found", "Path not found");
      if (sources.length > 1000) fail("invalid", "Rename moves at most 1000 paths");
      const moving = new Set(sources);
      const moved = sources.map(p => [p, to + p.slice(from.length), tree[p]] as const);
      // Anything staying put must not sit at, above or below a destination.
      const folders = new Set<string>();
      for (const path of Object.keys(tree)) if (!moving.has(path)) { const parts = path.split("/"); for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/")); }
      for (const [, next] of moved) {
        validPath(next);
        const parts = next.split("/");
        const above = parts.slice(0, -1).some((_, i) => { const up = parts.slice(0, i + 1).join("/"); return own(tree, up) && !moving.has(up); });
        if ((own(tree, next) && !moving.has(next)) || folders.has(next) || above) fail("conflict", "Destination already exists");
      }
      for (const [old] of moved) delete tree[old];
      for (const [, next, hash] of moved) tree[next] = hash;
      checkTree(tree);
      const data = { parent, tree, author: cid, message, at: this.#at() };
      const commit: Commit = { ...data, id: commitHash(data) };
      if (!repo.commits.some(c => c.id === commit.id)) repo.commits.push(commit);
      repo.branches[input.branch] = commit.id;
      return { commit, moved: moved.length };
    }, repoId);
  }
  /**
   * Bring one file, or every file under a folder, back to the content it had in an earlier version, as a new commit on
   * `branch` (history is never rewritten). Paths the old version did not have are removed from the branch. Refused when
   * the branch is protected or moved, the path is in neither version, or nothing would change.
   */
  restore(cid: string, orgId: string, repoId: string, input: RestoreInput): RestoreResult {
    return this.#run(cid, orgId, "repo:write", `restore:${String(input?.branch)}`, (org): RestoreResult => {
      if (!input || typeof input !== "object") fail("invalid", "Restore input required");
      validName(input.branch); validPath(input.path);
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, input.branch)) fail("not_found", "Branch not found");
      if (repo.protectedBranches?.includes(input.branch)) fail("forbidden", "Protected branch: change it by merging another branch");
      const parent = repo.branches[input.branch];
      if (input.expectedHead !== parent) fail("conflict", "Branch head changed; reload before restoring");
      const old = this.#commit(repo, input.commit).tree;
      const message = input.message === undefined ? `Restore ${input.path.slice(0, 200)} from ${input.commit.slice(0, 8)}` : input.message;
      if (typeof message !== "string" || !message.trim() || message.length > 4000) fail("invalid", "Restore message required (up to 4000 characters)");
      const tree: Record<string, string> = parent ? { ...this.#commit(repo, parent).tree } : {};
      const inScope = (p: string) => p === input.path || p.startsWith(`${input.path}/`);
      const had = Object.keys(old).filter(inScope); const has = Object.keys(tree).filter(inScope);
      if (!had.length && !has.length) fail("not_found", "Path not found");
      if (had.length > 1000 || has.length > 1000) fail("invalid", "Restore touches at most 1000 paths");
      let restored = 0, removed = 0;
      for (const path of has) if (!own(old, path)) { delete tree[path]; removed++; }
      for (const path of had) if (tree[path] !== old[path]) { tree[path] = old[path]; restored++; }
      if (restored + removed === 0) fail("invalid", "Nothing to restore: the branch already matches that version");
      checkTree(tree);
      const data = { parent, tree, author: cid, message, at: this.#at() };
      const commit: Commit = { ...data, id: commitHash(data) };
      if (!repo.commits.some(c => c.id === commit.id)) repo.commits.push(commit);
      repo.branches[input.branch] = commit.id;
      return { commit, restored, removed };
    }, repoId);
  }
  createBranch(cid: string, orgId: string, repoId: string, name: string, commitId: string | null) {
    return this.#run(cid, orgId, "repo:write", `branch.create:${name}`, org => {
      validName(name); const repo = this.#repo(org, repoId);
      if (own(repo.branches, name)) fail("conflict", "Branch exists");
      if (commitId !== null) this.#commit(repo, commitId);
      repo.branches[name] = commitId;
    }, repoId);
  }
  /**
   * Delete a branch pointer. `main` can never be deleted. `expectedHead` must equal the branch head, so a
   * branch that moved since the caller looked is not deleted. Commits stay in the repository (history, tags and
   * merges that reference them still verify); only the movable name goes away.
   */
  deleteBranch(cid: string, orgId: string, repoId: string, name: string, expectedHead: string | null) {
    return this.#run(cid, orgId, "repo:write", `branch.delete:${name}`, org => {
      validName(name); const repo = this.#repo(org, repoId);
      if (name === "main") fail("invalid", "The main branch cannot be deleted");
      if (!own(repo.branches, name)) fail("not_found", "Branch not found");
      if (repo.protectedBranches?.includes(name)) fail("forbidden", "Protected branch: unprotect it before deleting");
      if (repo.branches[name] !== expectedHead) fail("conflict", "Branch moved since it was read");
      delete repo.branches[name];
    }, repoId);
  }
  /**
   * Rename a branch pointer. `main` can neither be renamed nor taken as a new name, the new name must be free, and a
   * protected branch must be unprotected first. `expectedHead` must equal the branch head. Commits and tags keep
   * their ids; only the movable name changes.
   */
  renameBranch(cid: string, orgId: string, repoId: string, from: string, to: string, expectedHead: string | null) {
    return this.#run(cid, orgId, "repo:write", `branch.rename:${from}`, org => {
      validName(from); validName(to); const repo = this.#repo(org, repoId);
      if (from === "main") fail("invalid", "The main branch cannot be renamed");
      if (from === to) fail("invalid", "The new name is the same as the old one");
      if (!own(repo.branches, from)) fail("not_found", "Branch not found");
      if (own(repo.branches, to)) fail("conflict", "Branch exists");
      if (repo.protectedBranches?.includes(from)) fail("forbidden", "Protected branch: unprotect it before renaming");
      if (repo.branches[from] !== expectedHead) fail("conflict", "Branch moved since it was read");
      repo.branches[to] = repo.branches[from]; delete repo.branches[from];
    }, repoId);
  }
  /** Protect or unprotect a branch (administrators). Protected branches refuse direct commits and deletion; merges still apply. */
  setBranchProtection(cid: string, orgId: string, repoId: string, name: string, protect: boolean) {
    return this.#run(cid, orgId, "repo:admin", `branch.${protect ? "protect" : "unprotect"}:${name}`, org => {
      validName(name); const repo = this.#repo(org, repoId);
      if (!own(repo.branches, name)) fail("not_found", "Branch not found");
      if (typeof protect !== "boolean") fail("invalid", "protect must be true or false");
      const set = new Set(repo.protectedBranches ?? []);
      if (protect) set.add(name); else set.delete(name);
      if (set.size) repo.protectedBranches = [...set].sort(); else delete repo.protectedBranches;
    }, repoId);
  }
  createTag(cid: string, orgId: string, repoId: string, name: string, commitId: string) {
    return this.#run(cid, orgId, "repo:write", `tag.create:${name}`, org => {
      validName(name); const repo = this.#repo(org, repoId); this.#commit(repo, commitId);
      if (own(repo.tags, name)) fail("conflict", "Tags are immutable");
      repo.tags[name] = commitId;
    }, repoId);
  }
  /**
   * Merge branch `source` into branch `target`, file by file against their nearest common ancestor.
   * A path changed on only one side takes that side; a path changed identically on both is kept.
   * A UTF-8 text file changed on both sides is merged line by line when the edits do not overlap
   * (listed in `textMerged`); anything else changed differently on both is a conflict and nothing is
   * written. Binary artifacts are never line-merged and stay byte-exact. `expectedHead` guards the target head.
   */
  merge(cid: string, orgId: string, repoId: string, input: MergeInput): MergeResult {
    return this.#run(cid, orgId, "repo:write", `merge:${String(input?.source)}>${String(input?.target)}`, org => this.#mergeIn(this.#repo(org, repoId), cid, input), repoId);
  }
  /**
   * The merge itself, on a repository already inside an audited write. `merge` and pull request merges both use it.
   * "merge" (default): fast-forward or a merge commit. "squash": always one commit on the target, with no second parent.
   * Nothing is written on "conflict" or "up-to-date".
   */
  #mergeIn(repo: Repository, cid: string, input: MergeInput, mode: "merge" | "squash" = "merge"): MergeResult {
    if (!input || typeof input !== "object") fail("invalid", "Merge input required");
    validName(input.source); validName(input.target);
    if (input.source === input.target) fail("invalid", "Choose two different branches to merge");
    if (!own(repo.branches, input.source) || !own(repo.branches, input.target)) fail("not_found", "Branch not found");
    const source = repo.branches[input.source]; const target = repo.branches[input.target];
    if (input.expectedHead !== target) fail("conflict", "Branch head changed; reload before merging");
    if (source === null) fail("invalid", "The source branch has no commits to merge");
    const byId = new Map(repo.commits.map(c => [c.id, c]));
    const sourceCommit = byId.get(source!)!;
    const resolutions = this.#resolutions(input.resolutions);
    const refuseResolutions = () => { if (resolutions.size) fail("invalid", "Resolutions are only for conflicting paths"); };
    if (target !== null && ancestry(byId, target).has(source!)) { refuseResolutions(); return { status: "up-to-date", commit: byId.get(target)!, base: source }; }
    if (mode === "merge" && (target === null || ancestry(byId, source).has(target))) {
      refuseResolutions();
      repo.branches[input.target] = source;
      return { status: "fast-forward", commit: sourceCommit, base: target };
    }
    if (typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000) fail("invalid", "Merge message required (up to 4000 characters)");
    const base = target === null ? null : mergeBase(byId, target, source!);
    const baseTree = base ? byId.get(base)!.tree : {};
    const ours = target === null ? {} : byId.get(target)!.tree; const theirs = sourceCommit.tree;
    const tree: Record<string, string> = {}; const conflicts: string[] = []; const textMerged: string[] = []; const resolved: string[] = [];
    const bytes = (id: string) => Buffer.from(repo.objects[id], "base64");
    for (const path of [...new Set([...Object.keys(baseTree), ...Object.keys(ours), ...Object.keys(theirs)])].sort()) {
      const b = own(baseTree, path) ? baseTree[path] : null;
      const o = own(ours, path) ? ours[path] : null;
      const t = own(theirs, path) ? theirs[path] : null;
      let pick = o === t ? o : b === o ? t : b === t ? o : undefined;
      if (pick === undefined && b !== null && o !== null && t !== null) {
        // Both sides edited the same text file: merge it line by line when the edits do not overlap.
        const result = mergeText(bytes(b), bytes(o), bytes(t));
        if (result) { const id = hashBytes(result); repo.objects[id] = Buffer.from(result).toString("base64"); pick = id; textMerged.push(path); }
      }
      if (pick === undefined && resolutions.has(path)) {
        const choice = resolutions.get(path)!;
        if (choice === null) pick = null;
        else if (typeof choice === "object" && !(choice instanceof Uint8Array)) pick = choice.take === "target" ? o : t;
        else { const data = Buffer.from(choice); const id = hashBytes(data); repo.objects[id] = data.toString("base64"); pick = id; }
        resolved.push(path);
      }
      if (pick === undefined) conflicts.push(path);
      else if (pick !== null) tree[path] = pick;
    }
    if (resolved.length !== resolutions.size) fail("invalid", "Resolutions are only for conflicting paths");
    if (conflicts.length) return { status: "conflict", conflicts, base };
    checkTree(tree);
    const data = mode === "squash"
      ? { parent: target, tree, author: cid, message: input.message, at: this.#at() }
      : { parent: target, tree, author: cid, message: input.message, at: this.#at(), merged: source! };
    const commit: Commit = { ...data, id: commitHash(data) };
    if (!repo.commits.some(c => c.id === commit.id)) repo.commits.push(commit);
    repo.branches[input.target] = commit.id;
    return { status: "merged", commit, base, textMerged, resolved };
  }
  /**
   * Open a pull request from `head` into `base` (writers). Both branches must exist, differ, and point at different
   * commits; one open PR per base/head pair. Numbers are per repository and never reused.
   */
  openPullRequest(cid: string, orgId: string, repoId: string, input: { title: string; body?: string; base: string; head: string; draft?: boolean }): PullRequest {
    return this.#run(cid, orgId, "repo:write", "pull.open", org => {
      const repo = this.#repo(org, repoId);
      if (!input || typeof input !== "object") fail("invalid", "Pull request input required");
      validName(input.base); validName(input.head);
      if (input.base === input.head) fail("invalid", "Choose two different branches");
      if (!own(repo.branches, input.base) || !own(repo.branches, input.head)) fail("not_found", "Branch not found");
      if (repo.branches[input.head] === null) fail("invalid", "The head branch has no commits");
      if (repo.branches[input.head] === repo.branches[input.base]) fail("invalid", "The branches point at the same commit");
      if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 256) fail("invalid", "Title required (up to 256 characters)");
      const body = input.body ?? "";
      if (typeof body !== "string" || body.length > 65536) fail("invalid", "Body up to 65536 characters");
      const pulls = repo.pulls ?? (repo.pulls = []);
      if (pulls.some(p => p.state === "open" && p.base === input.base && p.head === input.head)) fail("conflict", "An open pull request already covers these branches");
      const now = this.#at();
      const pr: PullRequest = { number: (repo.pullNumber = (repo.pullNumber ?? 0) + 1), title: input.title.trim(), body, author: cid, base: input.base, head: input.head, draft: input.draft === true, state: "open", createdAt: now, updatedAt: now, reviews: [] };
      pulls.push(pr);
      return structuredClone(pr);
    }, repoId);
  }
  /** Pull requests of a repository, optionally filtered by state (readers). */
  pullRequests(cid: string, orgId: string, repoId: string, state: PullRequestState | "all" = "all"): PullRequest[] {
    return this.#run(cid, orgId, "repo:read", "pull.list", org => (this.#repo(org, repoId).pulls ?? []).filter(p => state === "all" || p.state === state), repoId);
  }
  /** One pull request with the current heads of its branches (readers). */
  pullRequest(cid: string, orgId: string, repoId: string, number: number): { pull: PullRequest; baseHead: string | null; headHead: string | null } {
    return this.#run(cid, orgId, "repo:read", "pull.read", org => {
      const repo = this.#repo(org, repoId);
      const pull = this.#pull(repo, number);
      return { pull, baseHead: repo.branches[pull.base] ?? null, headHead: repo.branches[pull.head] ?? null };
    }, repoId);
  }
  /**
   * CODEOWNERS status of a pull request (readers). The file is read from the base branch, so a pull request cannot
   * change its own owners. `changed` are the paths the pull request adds to its merge base; `gaps` are changed paths
   * whose owners have not approved yet. `file` is null when the base branch has no CODEOWNERS.
   */
  pullCodeOwners(cid: string, orgId: string, repoId: string, number: number): { file: string | null; changed: string[]; gaps: CodeOwnerGap[] } {
    return this.#run(cid, orgId, "repo:read", `pull.codeowners:#${Number(number)}`, org => {
      const repo = this.#repo(org, repoId);
      const pull = this.#pull(repo, number);
      return this.#codeOwnerReport(repo, pull, this.#approvers(pull));
    }, repoId);
  }
  /** Client ids whose latest review on a pull request is an approval, never the author. */
  #approvers(pull: PullRequest): string[] {
    const latest = new Map<string, ReviewState>();
    for (const r of pull.reviews) if (r.cid !== pull.author) latest.set(r.cid, r.state);
    return [...latest].filter(([, s]) => s === "approved").map(([c]) => c);
  }
  /**
   * Reads the base branch's CODEOWNERS files (repository root, and `products/<product>/` namespaces written over HTTP)
   * and diffs the pull request head against its merge base.
   */
  #codeOwnerReport(repo: Repository, pull: PullRequest, approvers: string[]): { file: string | null; changed: string[]; gaps: CodeOwnerGap[] } {
    const byId = new Map(repo.commits.map(c => [c.id, c]));
    const baseTip = repo.branches[pull.base] ?? null;
    const baseCommit = baseTip === null ? undefined : byId.get(baseTip);
    const headTip = repo.branches[pull.head] ?? null;
    const headCommit = headTip === null ? undefined : byId.get(headTip);
    if (!baseCommit || !headCommit) return { file: null, changed: [], gaps: [] };
    const sources = new Map<string, ReturnType<typeof parseCodeOwners>>();
    let file: string | null = null;
    for (const path of Object.keys(baseCommit.tree)) {
      const rootFile = (CODEOWNERS_PATHS as readonly string[]).includes(path);
      const productFile = /^products\/[^/]+\/CODEOWNERS$/.test(path);
      if (!rootFile && !productFile) continue;
      const key = productFile ? path.slice(0, -"CODEOWNERS".length) : "";
      if (sources.has(key)) continue;
      sources.set(key, parseCodeOwners(Buffer.from(repo.objects[baseCommit.tree[path]] ?? "", "base64").toString("utf8")));
      file ??= path;
    }
    if (sources.size === 0) return { file: null, changed: [], gaps: [] };
    const base = mergeBaseOf(byId, headTip!, ancestry(byId, baseTip));
    const before = base === null ? {} : byId.get(base)!.tree;
    const changed = changedPaths(before, headCommit.tree);
    return { file, changed, gaps: codeOwnerGapsForNamespaces(sources, changed, approvers) };
  }
  /**
   * Record a review (writers). Approving your own pull request is refused. Each review stands alone; the latest
   * review per reviewer decides the approval count.
   */
  reviewPullRequest(cid: string, orgId: string, repoId: string, number: number, input: { state: ReviewState; body?: string }): PullRequest {
    return this.#run(cid, orgId, "repo:write", `pull.review:#${Number(number)}:${String(input?.state)}`, org => {
      const pull = this.#pull(this.#repo(org, repoId), number);
      if (pull.state !== "open") fail("conflict", "The pull request is closed");
      if (!["approved", "changes_requested", "commented"].includes(input?.state)) fail("invalid", "Review state must be approved, changes_requested or commented");
      if (input.state === "approved" && pull.author === cid) fail("forbidden", "You cannot approve your own pull request");
      const body = input.body ?? "";
      if (typeof body !== "string" || body.length > 65536) fail("invalid", "Review body up to 65536 characters");
      const now = this.#at();
      pull.reviews.push({ cid, state: input.state, body, at: now });
      pull.updatedAt = now;
      return structuredClone(pull);
    }, repoId);
  }
  /**
   * Add an inline comment on one line of a file at the pull request head (readers, like issue comments). The file
   * must exist at the head branch tip, so a comment cannot point at nothing. Comments are numbered per pull request.
   */
  commentOnPullRequest(cid: string, orgId: string, repoId: string, number: number, input: { path: string; line: number; body: string }): PullRequest {
    return this.#run(cid, orgId, "repo:read", `pull.comment:#${Number(number)}`, org => {
      const repo = this.#repo(org, repoId);
      const pull = this.#pull(repo, number);
      if (pull.state !== "open") fail("conflict", "The pull request is not open");
      const path = input?.path;
      if (typeof path !== "string" || path.length === 0) fail("invalid", "Comment path is required");
      validPath(path);
      const line = input?.line;
      if (!Number.isSafeInteger(line) || (line as number) < 1 || (line as number) > 1_000_000) fail("invalid", "Comment line must be between 1 and 1000000");
      const body = input?.body;
      if (typeof body !== "string" || body.trim().length === 0 || body.length > 65536) fail("invalid", "Comment body is required, up to 65536 characters");
      const headTip = repo.branches[pull.head] ?? null;
      const headCommit = headTip === null ? undefined : repo.commits.find(c => c.id === headTip);
      if (!headCommit || !Object.hasOwn(headCommit.tree, path)) fail("invalid", "The file is not at the pull request head");
      const now = this.#at();
      const comments = pull.comments ??= [];
      comments.push({ id: comments.length + 1, cid, path, line: line as number, body, at: now, resolved: false });
      pull.updatedAt = now;
      return structuredClone(pull);
    }, repoId);
  }
  /**
   * Reply in the thread of an inline comment (readers, like comments; open pull requests only). Replies are numbered per
   * comment, and the body follows the same length rule as a comment. Replying does not change the resolved state.
   */
  replyToPullComment(cid: string, orgId: string, repoId: string, number: number, commentId: number, body: string): PullRequest {
    return this.#run(cid, orgId, "repo:read", `pull.comment.reply:#${Number(number)}:${Number(commentId)}`, org => {
      const repo = this.#repo(org, repoId);
      const pull = this.#pull(repo, number);
      if (pull.state !== "open") fail("conflict", "The pull request is not open");
      const comment = (pull.comments ?? []).find(c => c.id === commentId) ?? fail("not_found", "Comment not found");
      if (typeof body !== "string" || body.trim().length === 0 || body.length > 65536) fail("invalid", "Reply body is required, up to 65536 characters");
      const now = this.#at();
      const replies = comment.replies ??= [];
      replies.push({ id: replies.length + 1, cid, body, at: now });
      pull.updatedAt = now;
      return structuredClone(pull);
    }, repoId);
  }
  /** Resolve or reopen an inline comment (writers, or the comment's author). */
  resolvePullComment(cid: string, orgId: string, repoId: string, number: number, commentId: number, resolved: boolean): PullRequest {
    return this.#run(cid, orgId, "repo:read", `pull.comment.resolve:#${Number(number)}:${Number(commentId)}`, org => {
      const repo = this.#repo(org, repoId);
      const pull = this.#pull(repo, number);
      const comment = (pull.comments ?? []).find(c => c.id === commentId) ?? fail("not_found", "Comment not found");
      if (typeof resolved !== "boolean") fail("invalid", "resolved must be true or false");
      if (comment.cid !== cid) this.#authorize(cid, orgId, "repo:write");
      comment.resolved = resolved;
      pull.updatedAt = this.#at();
      return structuredClone(pull);
    }, repoId);
  }
  /** Mark a draft pull request ready for review (its author or a writer). */
  readyPullRequest(cid: string, orgId: string, repoId: string, number: number): PullRequest {
    return this.#run(cid, orgId, "repo:write", `pull.ready:#${Number(number)}`, org => {
      const pull = this.#pull(this.#repo(org, repoId), number);
      if (pull.state !== "open") fail("conflict", "The pull request is closed");
      pull.draft = false; pull.updatedAt = this.#at();
      return structuredClone(pull);
    }, repoId);
  }
  /** Close an open pull request without merging (writers). */
  closePullRequest(cid: string, orgId: string, repoId: string, number: number): PullRequest {
    return this.#run(cid, orgId, "repo:write", `pull.close:#${Number(number)}`, org => {
      const pull = this.#pull(this.#repo(org, repoId), number);
      if (pull.state !== "open") fail("conflict", "The pull request is not open");
      pull.state = "closed"; pull.closedAt = pull.updatedAt = this.#at();
      return structuredClone(pull);
    }, repoId);
  }
  /**
   * Merge an open pull request into its base (writers). Refused while it is a draft, while the latest review of any
   * reviewer requests changes, or while approvals are short: a protected base needs one approval from someone other
   * than the author. `expectedHead` is the compare-and-swap on the base head. Methods: merge (merge commit or
   * fast-forward), squash (one commit on base), rebase (fast-forward only; refused when base has moved on).
   * On a conflict nothing is written and the pull request stays open.
   */
  mergePullRequest(cid: string, orgId: string, repoId: string, number: number, input: { method: PullMergeMethod; expectedHead: string | null; message?: string }): MergeResult {
    return this.#run(cid, orgId, "repo:write", `pull.merge:#${Number(number)}:${String(input?.method)}`, org => {
      const repo = this.#repo(org, repoId);
      const pull = this.#pull(repo, number);
      if (pull.state !== "open") fail("conflict", "The pull request is not open");
      if (pull.draft) fail("conflict", "Mark the pull request ready for review before merging");
      if (!["merge", "squash", "rebase"].includes(input?.method)) fail("invalid", "Method must be merge, squash or rebase");
      const latest = new Map<string, ReviewState>();
      for (const r of pull.reviews) if (r.cid !== pull.author) latest.set(r.cid, r.state);
      if ([...latest.values()].includes("changes_requested")) fail("conflict", "A reviewer requested changes");
      const approvals = [...latest.values()].filter(s => s === "approved").length;
      const required = repo.protectedBranches?.includes(pull.base) ? 1 : 0;
      if (approvals < required) fail("forbidden", "Not enough approvals to merge into this branch");
      const owners = this.#codeOwnerReport(repo, pull, this.#approvers(pull)).gaps;
      if (owners.length > 0) fail("forbidden", `Code owner approval required for ${owners.length} changed path(s)`);
      if (input.method === "rebase") {
        const byId = new Map(repo.commits.map(c => [c.id, c]));
        const head = repo.branches[pull.head]!; const base = repo.branches[pull.base] ?? null;
        if (base !== null && !ancestry(byId, head).has(base)) fail("conflict", "Rebase needs the head to contain the base; use merge or squash");
        if (input.expectedHead !== base) fail("conflict", "Base branch head changed; reload before merging");
        if (base === head) fail("invalid", "Nothing to merge");
        const result = this.#mergeIn(repo, cid, { source: pull.head, target: pull.base, expectedHead: base, message: "rebase" }, "merge");
        return this.#finishPull(repo, pull, result, input.method);
      }
      const mode = input.method === "squash" ? "squash" : "merge";
      const result = this.#mergeIn(repo, cid, { source: pull.head, target: pull.base, expectedHead: input.expectedHead, message: input.message ?? `Merge pull request #${pull.number} from ${pull.head}` }, mode);
      return this.#finishPull(repo, pull, result, input.method);
    }, repoId);
  }
  /** Open an issue (readers may report problems). Labels, assignees and milestones are set by writers afterwards. */
  openIssue(cid: string, orgId: string, repoId: string, input: { title: string; body?: string }): Issue {
    return this.#run(cid, orgId, "repo:read", "issue.open", org => {
      const repo = this.#repo(org, repoId);
      const now = this.#at();
      const issues = repo.issues ?? (repo.issues = []);
      const issue: Issue = { number: (repo.pullNumber = (repo.pullNumber ?? 0) + 1), title: checkIssueTitle(input?.title), body: checkIssueBody(input?.body), author: cid, state: "open", labels: [], assignees: [], createdAt: now, updatedAt: now, comments: [] };
      issues.push(issue);
      return structuredClone(issue);
    }, repoId);
  }
  /** Issues of a repository, optionally filtered by state (readers). */
  issues(cid: string, orgId: string, repoId: string, state: IssueState | "all" = "open"): Issue[] {
    return this.#run(cid, orgId, "repo:read", "issue.list", org => (this.#repo(org, repoId).issues ?? []).filter(i => state === "all" || i.state === state), repoId);
  }
  /** One issue with the `#N` numbers its body and comments mention (readers). */
  issue(cid: string, orgId: string, repoId: string, number: number): { issue: Issue; mentions: number[] } {
    return this.#run(cid, orgId, "repo:read", "issue.read", org => {
      const issue = this.#issue(this.#repo(org, repoId), number);
      const text = [issue.body, ...issue.comments.map(c => c.body)].join("\n");
      return { issue, mentions: issueMentions(text).filter(n => n !== issue.number) };
    }, repoId);
  }
  /**
   * Wiki pages of a repository, by title (readers). Summaries only: use `wikiPage` for the body and revisions.
   */
  wikiPages(cid: string, orgId: string, repoId: string): Array<Omit<WikiPage, "history">> {
    return this.#run(cid, orgId, "repo:read", "wiki.list", org => (this.#repo(org, repoId).wiki ?? [])
      .map(({ history: _history, ...page }) => page)
      .sort((a, b) => a.title.localeCompare(b.title) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)), repoId);
  }
  /** One wiki page with its full revision history (readers). */
  wikiPage(cid: string, orgId: string, repoId: string, slug: string): WikiPage {
    return this.#run(cid, orgId, "repo:read", `wiki.read:${String(slug)}`, org => structuredClone(this.#wikiPage(this.#repo(org, repoId), slug)), repoId);
  }
  #wikiPage(repo: Repository, slug: string): WikiPage {
    return (repo.wiki ?? []).find(p => p.slug === slug) ?? fail("not_found", "Wiki page not found");
  }
  /**
   * Create or edit a wiki page (writers). Omit `slug` to derive it from the title; a new slug creates the page.
   * `expectedRevision` (optional) refuses the write when someone else saved in between. Saving the same title and body
   * changes nothing and adds no revision.
   */
  saveWikiPage(cid: string, orgId: string, repoId: string, input: { slug?: string; title: string; body?: string; expectedRevision?: number }): WikiPage {
    const title = checkWikiTitle(input?.title);
    const body = checkWikiBody(input?.body ?? "");
    const slug = checkWikiSlug(input?.slug ?? slugForTitle(title));
    if (input?.expectedRevision !== undefined && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)) fail("invalid", "expectedRevision must be a positive integer");
    return this.#run(cid, orgId, "repo:write", `wiki.save:${slug}`, org => {
      const repo = this.#repo(org, repoId);
      const pages = repo.wiki ?? (repo.wiki = []);
      const now = this.#at();
      const existing = pages.find(p => p.slug === slug);
      if (!existing) {
        if (pages.length >= WIKI_PAGES_PER_REPOSITORY_MAX) fail("capacity", "Wiki page limit reached for this repository");
        if (input?.expectedRevision !== undefined && input.expectedRevision !== 0) fail("conflict", "The page does not exist yet");
        const page: WikiPage = { slug, title, body, createdAt: now, updatedAt: now, updatedBy: cid, revision: 1, history: [{ revision: 1, cid, at: now, title, body }] };
        pages.push(page);
        return structuredClone(page);
      }
      if (input?.expectedRevision !== undefined && input.expectedRevision !== existing.revision) fail("conflict", "The page changed; reload before saving");
      if (existing.title === title && existing.body === body) return structuredClone(existing);
      existing.revision += 1;
      existing.title = title; existing.body = body; existing.updatedAt = now; existing.updatedBy = cid;
      existing.history = trimHistory([...existing.history, { revision: existing.revision, cid, at: now, title, body }]);
      return structuredClone(existing);
    }, repoId);
  }
  /** Delete a wiki page and its history (writers). */
  deleteWikiPage(cid: string, orgId: string, repoId: string, slug: string): void {
    this.#run(cid, orgId, "repo:write", `wiki.delete:${String(slug)}`, org => {
      const repo = this.#repo(org, repoId);
      const pages = repo.wiki ?? [];
      const index = pages.findIndex(p => p.slug === slug);
      if (index === -1) fail("not_found", "Wiki page not found");
      pages.splice(index, 1);
      return null;
    }, repoId);
  }
  #issue(repo: Repository, number: number): Issue {
    return (repo.issues ?? []).find(i => i.number === number) ?? fail("not_found", "Issue not found");
  }
  /** Comment on an issue (readers). Comments stay available after the issue is closed. */
  commentIssue(cid: string, orgId: string, repoId: string, number: number, body: string): Issue {
    return this.#run(cid, orgId, "repo:read", `issue.comment:#${Number(number)}`, org => {
      const issue = this.#issue(this.#repo(org, repoId), number);
      const text = checkIssueBody(body);
      if (!text.trim()) fail("invalid", "Comment cannot be empty");
      const now = this.#at();
      issue.comments.push({ id: issue.comments.length + 1, cid, body: text, at: now });
      issue.updatedAt = now;
      return structuredClone(issue);
    }, repoId);
  }
  /** Edit an issue's title or body: its author or any writer. */
  editIssue(cid: string, orgId: string, repoId: string, number: number, input: { title?: string; body?: string }): Issue {
    return this.#run(cid, orgId, "repo:read", `issue.edit:#${Number(number)}`, org => {
      const issue = this.#issue(this.#repo(org, repoId), number);
      this.#assertAuthorOrWriter(org, cid, issue.author);
      if (input?.title !== undefined) issue.title = checkIssueTitle(input.title);
      if (input?.body !== undefined) issue.body = checkIssueBody(input.body);
      issue.updatedAt = this.#at();
      return structuredClone(issue);
    }, repoId);
  }
  /** Close an issue (its author or a writer). `completed` or `not_planned`. */
  closeIssue(cid: string, orgId: string, repoId: string, number: number, reason: IssueCloseReason = "completed"): Issue {
    return this.#run(cid, orgId, "repo:read", `issue.close:#${Number(number)}`, org => {
      const issue = this.#issue(this.#repo(org, repoId), number);
      this.#assertAuthorOrWriter(org, cid, issue.author);
      if (issue.state !== "open") fail("conflict", "The issue is already closed");
      if (reason !== "completed" && reason !== "not_planned") fail("invalid", "Close reason must be completed or not_planned");
      issue.state = "closed"; issue.closeReason = reason; issue.closedAt = issue.updatedAt = this.#at();
      return structuredClone(issue);
    }, repoId);
  }
  /** Reopen a closed issue (its author or a writer). */
  reopenIssue(cid: string, orgId: string, repoId: string, number: number): Issue {
    return this.#run(cid, orgId, "repo:read", `issue.reopen:#${Number(number)}`, org => {
      const issue = this.#issue(this.#repo(org, repoId), number);
      this.#assertAuthorOrWriter(org, cid, issue.author);
      if (issue.state !== "closed") fail("conflict", "The issue is not closed");
      delete issue.closeReason; delete issue.closedAt; delete issue.closedByPull;
      issue.state = "open"; issue.updatedAt = this.#at();
      return structuredClone(issue);
    }, repoId);
  }
  /** Labels defined on a repository (readers). */
  labels(cid: string, orgId: string, repoId: string): Label[] {
    return this.#run(cid, orgId, "repo:read", "label.list", org => structuredClone(this.#repo(org, repoId).labels ?? []), repoId);
  }
  /** Define a label (writers). Names are unique without regard to case. */
  createLabel(cid: string, orgId: string, repoId: string, input: { name: string; color?: string; description?: string }): Label {
    return this.#run(cid, orgId, "repo:write", "label.create", org => {
      const repo = this.#repo(org, repoId);
      const name = checkLabelName(input?.name);
      const labels = repo.labels ?? (repo.labels = []);
      if (labels.some(l => l.name.toLowerCase() === name.toLowerCase())) fail("conflict", "A label with that name already exists");
      if (labels.length >= LABEL_PER_REPOSITORY_MAX) fail("capacity", "Label limit reached for this repository");
      const description = input?.description ?? "";
      if (typeof description !== "string" || description.length > 200) fail("invalid", "Label description up to 200 characters");
      const label: Label = { name, color: checkLabelColor(input?.color), description };
      labels.push(label);
      return structuredClone(label);
    }, repoId);
  }
  /** Delete a label and remove it from every issue (writers). */
  deleteLabel(cid: string, orgId: string, repoId: string, name: string): void {
    this.#run(cid, orgId, "repo:write", "label.delete", org => {
      const repo = this.#repo(org, repoId);
      const labels = repo.labels ?? [];
      const at = labels.findIndex(l => l.name === name);
      if (at < 0) fail("not_found", "Label not found");
      labels.splice(at, 1);
      for (const issue of repo.issues ?? []) issue.labels = issue.labels.filter(l => l !== name);
      return undefined;
    }, repoId);
  }
  /** Replace an issue's label set (writers). Every label must already exist on the repository. */
  setIssueLabels(cid: string, orgId: string, repoId: string, number: number, labels: string[]): Issue {
    return this.#run(cid, orgId, "repo:write", `issue.labels:#${Number(number)}`, org => {
      const repo = this.#repo(org, repoId);
      const issue = this.#issue(repo, number);
      issue.labels = checkLabelList(labels, repo.labels ?? []);
      issue.updatedAt = this.#at();
      return structuredClone(issue);
    }, repoId);
  }
  /** Replace an issue's assignees (writers). Each must be a member of this organization. */
  setIssueAssignees(cid: string, orgId: string, repoId: string, number: number, assignees: string[]): Issue {
    return this.#run(cid, orgId, "repo:write", `issue.assignees:#${Number(number)}`, org => {
      const issue = this.#issue(this.#repo(org, repoId), number);
      const names = checkAssignees(assignees);
      for (const who of names) if (!org.members.some(m => m.cid === who)) fail("invalid", "Assignee is not a member of this organization");
      issue.assignees = names;
      issue.updatedAt = this.#at();
      return structuredClone(issue);
    }, repoId);
  }
  /** Milestones defined on a repository (readers). */
  milestones(cid: string, orgId: string, repoId: string): Milestone[] {
    return this.#run(cid, orgId, "repo:read", "milestone.list", org => structuredClone(this.#repo(org, repoId).milestones ?? []), repoId);
  }
  /** Define a milestone (writers). */
  createMilestone(cid: string, orgId: string, repoId: string, input: { title: string; description?: string; dueOn?: string }): Milestone {
    return this.#run(cid, orgId, "repo:write", "milestone.create", org => {
      const repo = this.#repo(org, repoId);
      const title = checkMilestoneTitle(input?.title);
      const milestones = repo.milestones ?? (repo.milestones = []);
      if (milestones.some(m => m.title === title)) fail("conflict", "A milestone with that title already exists");
      if (milestones.length >= MILESTONES_PER_REPOSITORY_MAX) fail("capacity", "Milestone limit reached for this repository");
      const description = input?.description ?? "";
      if (typeof description !== "string" || description.length > 2000) fail("invalid", "Milestone description up to 2000 characters");
      if (input?.dueOn !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.dueOn)) fail("invalid", "Due date must be YYYY-MM-DD");
      const milestone: Milestone = { title, description, state: "open", createdAt: this.#at(), ...(input?.dueOn ? { dueOn: input.dueOn } : {}) };
      milestones.push(milestone);
      return structuredClone(milestone);
    }, repoId);
  }
  /** Set an issue's milestone by title (writers); null clears it. */
  setIssueMilestone(cid: string, orgId: string, repoId: string, number: number, milestone: string | null): Issue {
    return this.#run(cid, orgId, "repo:write", `issue.milestone:#${Number(number)}`, org => {
      const repo = this.#repo(org, repoId);
      const issue = this.#issue(repo, number);
      if (milestone === null) delete issue.milestone;
      else {
        if (!(repo.milestones ?? []).some(m => m.title === milestone)) fail("not_found", "Milestone not found");
        issue.milestone = milestone;
      }
      issue.updatedAt = this.#at();
      return structuredClone(issue);
    }, repoId);
  }
  #assertAuthorOrWriter(org: Organization, cid: string, author: string) {
    if (cid === author) return;
    const role = org.members.find(m => m.cid === cid)?.role;
    if (!role || role === "reader") fail("forbidden", "Writer required");
  }
  #finishPull(repo: Repository, pull: PullRequest, result: MergeResult, method: PullMergeMethod): MergeResult {
    if (result.status === "merged" || result.status === "fast-forward") {
      pull.state = "merged"; pull.mergedCommit = result.commit.id; pull.mergeMethod = method; pull.closedAt = pull.updatedAt = this.#at();
      // Closing keywords in the pull request title or body close open issues of THIS repository only.
      const now = pull.closedAt;
      for (const n of closingIssueNumbers(`${pull.title}\n${pull.body}`)) {
        const issue = (repo.issues ?? []).find(i => i.number === n);
        if (!issue || issue.state !== "open") continue;
        issue.state = "closed"; issue.closeReason = "completed"; issue.closedAt = issue.updatedAt = now; issue.closedByPull = pull.number;
      }
    }
    return result;
  }
  #pull(repo: Repository, number: number): PullRequest {
    return (repo.pulls ?? []).find(p => p.number === number) ?? fail("not_found", "Pull request not found");
  }
  /**
   * Undo one earlier commit on a branch by writing a new commit; history is never rewritten. Each path the
   * commit changed goes back to its parent's version when the branch still holds the commit's version (or a text
   * edit elsewhere in the file that does not overlap). Anything edited since in a way that cannot be combined is
   * listed as a conflict and nothing is written. Merge commits cannot be reverted. Protected branches refuse it
   * like any direct commit. `expectedHead` guards the branch head.
   */
  revert(cid: string, orgId: string, repoId: string, input: RevertInput): RevertResult {
    return this.#run(cid, orgId, "repo:write", `revert:${String(input?.branch)}`, (org): RevertResult => {
      if (!input || typeof input !== "object") fail("invalid", "Revert input required");
      validName(input.branch);
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, input.branch)) fail("not_found", "Branch not found");
      if (repo.protectedBranches?.includes(input.branch)) fail("forbidden", "Protected branch: change it by merging another branch");
      const head = repo.branches[input.branch];
      if (input.expectedHead !== head) fail("conflict", "Branch head changed; reload before reverting");
      if (typeof input.commit !== "string") fail("invalid", "Commit to revert required");
      const target = this.#commit(repo, input.commit);
      if (target.merged) fail("invalid", "A merge commit cannot be reverted");
      const byId = new Map(repo.commits.map(c => [c.id, c]));
      if (head === null || !ancestry(byId, head).has(target.id)) fail("invalid", "That version is not part of this branch");
      const message = input.message === undefined ? `Revert "${target.message.split(LINE_BREAK)[0].slice(0, 200)}"` : input.message;
      if (typeof message !== "string" || !message.trim() || message.length > 4000) fail("invalid", "Revert message required (up to 4000 characters)");
      const before = target.parent ? byId.get(target.parent)!.tree : {};
      const ours = byId.get(head!)!.tree;
      const { tree, conflicts, textMerged } = this.#threeWay(repo, target.tree, before, ours);
      if (conflicts.length) return { status: "conflict", conflicts };
      checkTree(tree);
      const unchanged = Object.keys(tree).length === Object.keys(ours).length && Object.keys(tree).every(p => own(ours, p) && ours[p] === tree[p]);
      if (unchanged) fail("invalid", "Nothing to revert: the branch already matches the version before that commit");
      const data = { parent: head, tree, author: cid, message, at: this.#at() };
      const commit: Commit = { ...data, id: commitHash(data) };
      if (!repo.commits.some(c => c.id === commit.id)) repo.commits.push(commit);
      repo.branches[input.branch] = commit.id;
      return { status: "reverted", commit, textMerged };
    }, repoId);
  }
  /** Per-path three-way combine of `theirs` onto `ours` relative to `base`; text edits that do not overlap are merged line by line. */
  #threeWay(repo: Repository, base: Record<string, string>, theirs: Record<string, string>, ours: Record<string, string>) {
    const tree: Record<string, string> = {}; const conflicts: string[] = []; const textMerged: string[] = [];
    const bytes = (id: string) => Buffer.from(repo.objects[id], "base64");
    for (const path of [...new Set([...Object.keys(base), ...Object.keys(theirs), ...Object.keys(ours)])].sort()) {
      const b = own(base, path) ? base[path] : null;
      const o = own(ours, path) ? ours[path] : null;
      const t = own(theirs, path) ? theirs[path] : null;
      let pick = o === t ? o : b === o ? t : b === t ? o : undefined;
      if (pick === undefined && b !== null && o !== null && t !== null) {
        const result = mergeText(bytes(b), bytes(o), bytes(t));
        if (result) { const id = hashBytes(result); repo.objects[id] = Buffer.from(result).toString("base64"); pick = id; textMerged.push(path); }
      }
      if (pick === undefined) conflicts.push(path);
      else if (pick !== null) tree[path] = pick;
    }
    return { tree, conflicts, textMerged };
  }
  /**
   * Copy one commit's changes onto a branch as a new commit (the commit may come from any branch). Same combine rules
   * as `revert`: non-overlapping text edits merge, anything else is a conflict and nothing is written. Merge commits
   * and commits already part of the branch are refused; protected branches refuse it like any direct commit.
   */
  cherryPick(cid: string, orgId: string, repoId: string, input: CherryPickInput): CherryPickResult {
    return this.#run(cid, orgId, "repo:write", `cherry-pick:${String(input?.branch)}`, (org): CherryPickResult => {
      if (!input || typeof input !== "object") fail("invalid", "Cherry-pick input required");
      validName(input.branch);
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, input.branch)) fail("not_found", "Branch not found");
      if (repo.protectedBranches?.includes(input.branch)) fail("forbidden", "Protected branch: change it by merging another branch");
      const head = repo.branches[input.branch];
      if (input.expectedHead !== head) fail("conflict", "Branch head changed; reload before cherry-picking");
      if (typeof input.commit !== "string") fail("invalid", "Commit to cherry-pick required");
      const source = this.#commit(repo, input.commit);
      if (source.merged) fail("invalid", "A merge commit cannot be cherry-picked");
      const byId = new Map(repo.commits.map(c => [c.id, c]));
      if (head !== null && ancestry(byId, head).has(source.id)) fail("invalid", "That version is already part of this branch");
      const message = input.message === undefined ? source.message : input.message;
      if (typeof message !== "string" || !message.trim() || message.length > 4000) fail("invalid", "Cherry-pick message required (up to 4000 characters)");
      const before = source.parent ? byId.get(source.parent)!.tree : {};
      const ours = head === null ? {} : byId.get(head)!.tree;
      const { tree, conflicts, textMerged } = this.#threeWay(repo, before, source.tree, ours);
      if (conflicts.length) return { status: "conflict", conflicts };
      checkTree(tree);
      const unchanged = Object.keys(tree).length === Object.keys(ours).length && Object.keys(tree).every(p => own(ours, p) && ours[p] === tree[p]);
      if (unchanged) fail("invalid", "Nothing to cherry-pick: the branch already has those changes");
      const data = { parent: head, tree, author: cid, message, at: this.#at() };
      const commit: Commit = { ...data, id: commitHash(data) };
      if (!repo.commits.some(c => c.id === commit.id)) repo.commits.push(commit);
      repo.branches[input.branch] = commit.id;
      return { status: "picked", commit, textMerged };
    }, repoId);
  }
  #resolutions(value: MergeInput["resolutions"]): Map<string, MergeResolution> {
    const out = new Map<string, MergeResolution>();
    if (value === undefined) return out;
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("invalid", "Resolutions must be a path map");
    let bytes = 0;
    for (const path of Object.keys(value)) {
      if (out.size >= 1000) fail("invalid", "Too many resolutions");
      validPath(path);
      const choice = value[path];
      if (choice === null || typeof choice === "string" || choice instanceof Uint8Array) {
        if (choice !== null) { bytes += typeof choice === "string" ? Buffer.byteLength(choice) : choice.byteLength; if (bytes > 10 * 1024 * 1024) fail("invalid", "Resolutions exceed 10 MiB"); }
        out.set(path, choice);
      } else if (choice && typeof choice === "object" && (choice.take === "target" || choice.take === "source") && Object.keys(choice).length === 1) out.set(path, { take: choice.take });
      else fail("invalid", "Invalid resolution");
    }
    return out;
  }
  history(cid: string, orgId: string, repoId: string, branch = "main", limit = 100, before?: string): Commit[] {
    return this.#run(cid, orgId, "repo:read", "history.read", org => {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) fail("invalid", "History limit is 1–1000");
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, branch)) fail("not_found", "Branch not found");
      const byId = new Map(repo.commits.map(commit => [commit.id, commit]));
      const commits: Commit[] = []; let id = repo.branches[branch];
      if (before !== undefined) {
        if (typeof before !== "string" || !before) fail("invalid", "Invalid history cursor");
        while (id && id !== before) id = byId.get(id)!.parent;
        if (!id) return fail("not_found", "History cursor is not on this branch");
        id = byId.get(id)!.parent;
      }
      while (id && commits.length < limit) { const c = byId.get(id)!; commits.push(c); id = c.parent; }
      return commits;
    }, repoId);
  }
  /**
   * Versions on a branch (newest first, first-parent chain) in which one path was added, changed or deleted.
   * `limit` 1-200; `truncated` says more exist. Unknown paths return an empty list.
   */
  fileHistory(cid: string, orgId: string, repoId: string, branch: string, path: string, limit = 50): { commits: Commit[]; truncated: boolean } {
    return this.#run(cid, orgId, "repo:read", "history.file", org => {
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail("invalid", "limit must be 1-200");
      if (typeof path !== "string" || !path || path.length > 1024) fail("invalid", "Path required");
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, branch)) fail("not_found", "Branch not found");
      const byId = new Map(repo.commits.map(c => [c.id, c]));
      const commits: Commit[] = []; let truncated = false; let id = repo.branches[branch];
      while (id) {
        const c: Commit = byId.get(id)!; const prev: Commit | null = c.parent ? byId.get(c.parent)! : null;
        const now = own(c.tree, path) ? c.tree[path] : null;
        const was = prev && own(prev.tree, path) ? prev.tree[path] : null;
        if (now !== was) { if (commits.length >= limit) { truncated = true; break; } commits.push(c); }
        id = c.parent;
      }
      return { commits, truncated };
    }, repoId);
  }
  /**
   * How branch `head` differs from branch `base`: the versions only `head` has (`ahead`, newest first, at most
   * 200 with `aheadTotal` giving the full count), how many versions only `base` has (`behind`), and their nearest
   * common version (`mergeBase`, null for unrelated histories). Read only.
   */
  compare(cid: string, orgId: string, repoId: string, base: string, head: string): CompareResult {
    return this.#run(cid, orgId, "repo:read", "branches.compare", (org): CompareResult => {
      validName(base); validName(head);
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, base) || !own(repo.branches, head)) fail("not_found", "Branch not found");
      const baseId = repo.branches[base]; const headId = repo.branches[head];
      const byId = new Map(repo.commits.map(c => [c.id, c]));
      const inBase = ancestry(byId, baseId); const inHead = ancestry(byId, headId);
      const onlyHead = repo.commits.filter(c => inHead.has(c.id) && !inBase.has(c.id));
      const behind = repo.commits.filter(c => inBase.has(c.id) && !inHead.has(c.id)).length;
      const ahead = onlyHead.slice().reverse().slice(0, COMPARE_MAX_COMMITS);
      const common = baseId && headId ? mergeBase(byId, headId, baseId) : null;
      return { base: baseId, head: headId, mergeBase: common, ahead, aheadTotal: onlyHead.length, behind, truncated: onlyHead.length > ahead.length };
    }, repoId);
  }
  readFile(cid: string, orgId: string, repoId: string, commitId: string, path: string): Uint8Array {
    return this.#run(cid, orgId, "repo:read", "object.read", org => {
      validPath(path); const repo = this.#repo(org, repoId); const c = this.#commit(repo, commitId);
      if (!own(c.tree, path)) fail("not_found", "Path not found");
      const bytes = Buffer.from(repo.objects[c.tree[path]], "base64");
      if (hashBytes(bytes) !== c.tree[path]) fail("integrity", "Object hash mismatch");
      return bytes;
    }, repoId);
  }
  /**
   * Content-addressed file diff. No binary data is coerced into text. null = empty tree.
   * With `patch`, each entry also carries a unified line patch for UTF-8 text, or null for binary,
   * oversized or very different files and once the 1 MiB patch budget is spent.
   */
  diff(cid: string, orgId: string, repoId: string, from: string | null, to: string, options?: { patch?: boolean }) {
    return this.#run(cid, orgId, "repo:read", "diff.read", org => {
      const repo = this.#repo(org, repoId); const before = from === null ? {} : this.#commit(repo, from).tree;
      const after = this.#commit(repo, to).tree;
      let budget = PATCH_BUDGET;
      const bytes = (id: string | null) => id === null ? null : Buffer.from(repo.objects[id], "base64");
      return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap(path => {
        const oldHash = own(before, path) ? before[path] : null;
        const newHash = own(after, path) ? after[path] : null;
        if (oldHash === newHash) return [];
        const entry = { path, before: oldHash, after: newHash, kind: oldHash === null ? "added" : newHash === null ? "deleted" : "modified" };
        if (!options?.patch) return [entry];
        let patch = budget > 0 ? unifiedPatch(bytes(oldHash), bytes(newHash)) : null;
        if (patch !== null && patch.length > budget) patch = null;
        if (patch !== null) budget -= patch.length;
        return [{ ...entry, patch }];
      });
    }, repoId);
  }
  /**
   * Case-insensitive literal search over the UTF-8 text files of one version (no regular expressions, so a
   * query can never stall the host). Binary, NUL-containing and files over 1 MiB are counted in `skipped`.
   * At most 200 matches come back; `truncated` says there were more. Paths are searched in sorted order.
   */
  search(cid: string, orgId: string, repoId: string, commitId: string, query: string, limit = SEARCH_MAX_MATCHES): SearchResult {
    return this.#run(cid, orgId, "repo:read", "search.read", (org): SearchResult => {
      if (typeof query !== "string" || query.length < 1 || query.length > 200 || query.includes("\n") || query.includes("\0")) fail("invalid", "Search text must be 1-200 characters on one line");
      if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_MATCHES) fail("invalid", `limit must be 1-${SEARCH_MAX_MATCHES}`);
      const repo = this.#repo(org, repoId); const c = this.#commit(repo, commitId);
      const needle = query.toLowerCase(); const decoder = new TextDecoder("utf-8", { fatal: true });
      const matches: SearchMatch[] = []; let skipped = 0, truncated = false;
      for (const path of Object.keys(c.tree).sort()) {
        const bytes = Buffer.from(repo.objects[c.tree[path]], "base64");
        let body: string;
        try { if (bytes.length > SEARCH_FILE_BYTES || bytes.includes(0)) throw new Error("skip"); body = decoder.decode(bytes); } catch { skipped++; continue; }
        const lines = body.split(/\r\n|\n|\r/);
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].toLowerCase().includes(needle)) continue;
          if (matches.length >= limit) { truncated = true; break; }
          matches.push({ path, line: i + 1, text: lines[i].slice(0, SEARCH_LINE_CHARS) });
        }
        if (truncated) break;
      }
      return { matches, truncated, skipped };
    }, repoId);
  }
  /**
   * Every file under `folder` in one version as an uncompressed, deterministic ZIP (names are relative to the folder).
   * Content is verified against its hash first. Refused with `capacity` above 5000 files or 16 MiB, `not_found` when the folder is empty.
   */
  archive(cid: string, orgId: string, repoId: string, commitId: string, folder: string): ArchiveResult {
    return this.#run(cid, orgId, "repo:read", "archive.read", (org): ArchiveResult => {
      validPath(folder); const repo = this.#repo(org, repoId); const c = this.#commit(repo, commitId);
      const prefix = folder + "/"; const paths = Object.keys(c.tree).filter(p => p.startsWith(prefix)).sort();
      if (!paths.length) fail("not_found", "No files under that folder");
      if (paths.length > ARCHIVE_MAX_FILES) fail("capacity", `More than ${ARCHIVE_MAX_FILES} files`);
      let total = 0; const entries = paths.map(path => {
        const data = Buffer.from(repo.objects[c.tree[path]], "base64");
        if (hashBytes(data) !== c.tree[path]) return fail("integrity", "Object hash mismatch");
        total += data.length; if (total > ARCHIVE_MAX_BYTES) fail("capacity", "More than 16 MiB of content");
        return { name: path.slice(prefix.length), data };
      });
      return { files: entries.length, bytes: total, zip: zipStore(entries) };
    }, repoId);
  }
  /**
   * Which version introduced each line of a UTF-8 text file, following the first-parent history of the version.
   * `lines[i].commit` indexes `commits` (newest first). Texts are cut at 240 characters.
   */
  blame(cid: string, orgId: string, repoId: string, commitId: string, path: string): BlameResult {
    return this.#run(cid, orgId, "repo:read", "blame.read", (org): BlameResult => {
      validPath(path); const repo = this.#repo(org, repoId); const start = this.#commit(repo, commitId);
      if (!own(start.tree, path)) fail("not_found", "Path not found");
      const byId = new Map(repo.commits.map(c => [c.id, c]));
      const bytesOf = (c: Commit) => own(c.tree, path) ? Buffer.from(repo.objects[c.tree[path]], "base64") : null;
      // Only versions that changed the file matter; each is the first of a run that shares one content hash.
      const chain: Commit[] = []; let id: string | null = start.id;
      while (id) {
        const c: Commit = byId.get(id)!; const prev: Commit | null = c.parent ? byId.get(c.parent)! : null;
        const now = own(c.tree, path) ? c.tree[path] : null; const was = prev && own(prev.tree, path) ? prev.tree[path] : null;
        if (now !== was) chain.push(c);
        id = c.parent;
      }
      const owners = blameText([...chain.map(bytesOf), null]);
      if (!owners) return fail("invalid", "Blame needs a UTF-8 text file of at most 1 MiB and 20000 lines");
      const body = bytesOf(start)!.toString("utf8"); const text = body === "" ? [] : body.split(/(?<=\n)/);
      return {
        commits: chain.map(({ id, message, at }) => ({ id, message, at })),
        lines: text.map((t, i) => ({ commit: owners[i], text: t.replace(/\r?\n$/, "").slice(0, SEARCH_LINE_CHARS) })),
      };
    }, repoId);
  }
  /** Trusted auth adapter records credential issuance without storing any bearer in audit. */
  recordCredentialIssue(cid: string, orgId: string) {
    this.#run(cid, orgId, "repo:read", "credential.issue", () => undefined);
  }
  audit(cid: string, orgId: string, after?: number, limit?: number) {
    return this.#run(cid, orgId, "repo:admin", "audit.read", org => {
      if (after === undefined && limit === undefined) return [...org.audit];
      const cursor = after ?? 0; const size = limit ?? 100;
      if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(size) || size < 1 || size > 1000) fail("invalid", "Invalid audit page");
      return org.audit.slice(cursor, cursor + size);
    });
  }
  /** @deprecated Trusted server-internal API only; use CidLabyrinth.forSession for real CID authentication.
   * Bind only an authenticated CID. Host products can share this SDK without trusting client claims. */
  forClient(cid: string, orgId: string) {
    return {
      repositories: () => this.repositories(cid, orgId),
      createRepository: (name: string) => this.createRepository(cid, orgId, name),
      renameRepository: (repo: string, name: string) => this.renameRepository(cid, orgId, repo, name),
      deleteRepository: (repo: string, confirmName: string) => this.deleteRepository(cid, orgId, repo, confirmName),
      commit: (repo: string, input: CommitInput) => this.commit(cid, orgId, repo, input),
      readFile: (repo: string, commit: string, path: string) => this.readFile(cid, orgId, repo, commit, path),
      history: (repo: string, branch?: string, limit?: number, before?: string) => this.history(cid, orgId, repo, branch, limit, before),
      diff: (repo: string, from: string | null, to: string, options?: { patch?: boolean }) => this.diff(cid, orgId, repo, from, to, options),
      search: (repo: string, commit: string, query: string, limit?: number) => this.search(cid, orgId, repo, commit, query, limit),
      createBranch: (repo: string, name: string, from: string | null) => this.createBranch(cid, orgId, repo, name, from),
      setBranchProtection: (repo: string, name: string, protect: boolean) => this.setBranchProtection(cid, orgId, repo, name, protect),
      deleteBranch: (repo: string, name: string, expectedHead: string | null) => this.deleteBranch(cid, orgId, repo, name, expectedHead),
      renameBranch: (repo: string, from: string, to: string, expectedHead: string | null) => this.renameBranch(cid, orgId, repo, from, to, expectedHead),
      createTag: (repo: string, name: string, commit: string) => this.createTag(cid, orgId, repo, name, commit),
      merge: (repo: string, input: MergeInput) => this.merge(cid, orgId, repo, input),
      revert: (repo: string, input: RevertInput) => this.revert(cid, orgId, repo, input),
      cherryPick: (repo: string, input: CherryPickInput) => this.cherryPick(cid, orgId, repo, input),
      compare: (repo: string, base: string, head: string) => this.compare(cid, orgId, repo, base, head),
      fileHistory: (repo: string, branch: string, path: string, limit?: number) => this.fileHistory(cid, orgId, repo, branch, path, limit),
      rename: (repo: string, input: RenameInput) => this.rename(cid, orgId, repo, input),
      restore: (repo: string, input: RestoreInput) => this.restore(cid, orgId, repo, input),
      blame: (repo: string, commit: string, path: string) => this.blame(cid, orgId, repo, commit, path),
      archive: (repo: string, commit: string, folder: string) => this.archive(cid, orgId, repo, commit, folder),
    };
  }
}
