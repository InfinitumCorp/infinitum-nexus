import { validReleaseText, validAssetName, decodeAssetContent, releaseSummary, RELEASES_PER_REPOSITORY, RELEASE_ASSETS_PER_RELEASE } from "./releases.ts";
import type { StoredRelease, StoredAsset } from "./releases.ts";
import { putSecret, secretSummaries, validSecretName, validSecretValue } from "./secrets.ts";
import type { SecretSummary } from "./secrets.ts";
import { CODE_SEARCH_MAX_MATCHES, codeSearchQueryError, searchDefaultBranches } from "./code-search.ts";
import type { CodeSearchResult } from "./code-search.ts";
import { DEFAULT_LIMITS } from "./limits.ts";
import type { LabyrinthLimits } from "./limits.ts";
import { randomUUID } from "node:crypto";
import { assertExactOrigin, cumulusCorsHeaders, cumulusDomains, exactCorsOrigin } from "@infinitum/cid";
import { LabyrinthError, MemoryStorage } from "./model.ts";
import type { CherryPickInput, CherryPickResult, Commit, CommitInput, LabyrinthOptions, MergeInput, MergeResolution, MergeResult, Organization, RenameInput, RenameResult, RestoreInput, RestoreResult, RevertInput, RevertResult, Repository, Role, Scope } from "./model.ts";
import { auditHash, commitHash, hashBytes, validName, validPath, verifyAudit } from "./integrity.ts";
import { blameText, mergeText, unifiedPatch } from "./textmerge.ts";
import { zipStore } from "./zip.ts";
import { assertPushClean, SecretPushBlockedError } from "./secret-scan.ts";
import { CODE_SCAN_RECORDS, CodeScanError, codeScanRecord, parseSarif } from "./code-scanning.ts";
import { CODE_SCANNING_CONTEXT, COMMIT_STATUS_MAX, CommitStatusError, cleanStatusDescription, codeScanStatus, commitRollup, latestStatuses, validStatusContext, validStatusState } from "./commit-status.ts";
import type { StoredCommitStatus } from "./commit-status.ts";
import type { ScannedFile } from "./secret-scan.ts";
import { PACKAGES_PER_ORG, assertCanAddVersion, checkPackageBytes, findPackage, packageSummary, packageVersionSummary, policy, validPackageKind, validPackageName, validPackageVersion, verifyStoredPackageBytes } from "./package-registry.ts";
import type { StoredPackage, StoredPackageVersion } from "./package-registry.ts";
import { npmPackument } from "./npm-protocol.ts";
import { integrityDigest } from "./packages.ts";
import { DependencyAlertError, assertAdvisory, dependencyAlerts, lockedPackagesFromPackageLock } from "./dependency-alerts.ts";
import { WEBHOOK_MAX_PER_ORG, WebhookAdminError, appendPendingDeliveries, newWebhookId, newWebhookSecret, publicWebhook, validWebhookEvents, validWebhookUrl } from "./webhook-admin.ts";
import type { PendingWebhookDelivery, StoredWebhook, WebhookEvent } from "./webhook-admin.ts";
import { nextRetryDelayMs } from "./webhook-delivery.ts";
import type { AttemptOutcome } from "./webhook-delivery.ts";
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
const own = (record: object, key: string) => Object.hasOwn(record, key);
/** A file cannot also be a directory, even if intervening sorted names exist. */
const checkTree = (tree: Record<string, string>) => {
  for (const path of Object.keys(tree)) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) if (own(tree, parts.slice(0, i).join("/"))) fail("invalid", "File/directory collision");
  }
};
/** Every commit reachable from `id` through both parents, including `id`. */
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
    // Fail closed at startup: a malformed advisory list is a configuration error, never a silent empty list.
    try {
      for (const advisory of options.advisories ?? []) assertAdvisory(advisory);
    } catch (err) {
      fail("invalid", err instanceof DependencyAlertError ? `Advisory list rejected: ${err.message}` : "Advisory list rejected");
    }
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
  #repo(org: Organization, repoId: string) { return org.repositories.find(r => r.id === repoId) ?? fail("not_found", "Repository not found"); }
  #commit(repo: Repository, id: string) { return repo.commits.find(c => c.id === id) ?? fail("not_found", "Commit not found"); }
  #summary(repo: Repository) {
    return { id: repo.id, name: repo.name, visibility: repo.visibility, createdAt: repo.createdAt, branches: repo.branches, tags: repo.tags, protectedBranches: [...(repo.protectedBranches ?? [])] };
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
      this.#emit(org, "repository.create", { repository: repo.id, name }, this.#at());
      return this.#summary(repo);
    });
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
      this.#emit(org, "repository.delete", { repository: repoId }, this.#at());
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
    // Item 8 push gate: every new or changed text file is scanned before anything is written.
    const scanned: ScannedFile[] = [];
    for (const path in input.changes) {
      if (!own(input.changes, path)) continue;
      const value = input.changes[path];
      if (value !== null) scanned.push({ path, content: value });
    }
    try {
      assertPushClean(scanned);
    } catch (err) {
      if (err instanceof SecretPushBlockedError) fail("invalid", err.message);
      throw err;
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
      this.#emit(org, "push", { repository: repo.id, branch: input.branch, commit: commit.id }, this.#at());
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
    return this.#run(cid, orgId, "repo:write", `merge:${String(input?.source)}>${String(input?.target)}`, (org): MergeResult => {
      if (!input || typeof input !== "object") fail("invalid", "Merge input required");
      validName(input.source); validName(input.target);
      if (input.source === input.target) fail("invalid", "Choose two different branches to merge");
      const repo = this.#repo(org, repoId);
      if (!own(repo.branches, input.source) || !own(repo.branches, input.target)) fail("not_found", "Branch not found");
      const source = repo.branches[input.source]; const target = repo.branches[input.target];
      if (input.expectedHead !== target) fail("conflict", "Branch head changed; reload before merging");
      if (source === null) fail("invalid", "The source branch has no commits to merge");
      const byId = new Map(repo.commits.map(c => [c.id, c]));
      const sourceCommit = byId.get(source!)!;
      const resolutions = this.#resolutions(input.resolutions);
      const refuseResolutions = () => { if (resolutions.size) fail("invalid", "Resolutions are only for conflicting paths"); };
      if (target !== null && ancestry(byId, target).has(source!)) { refuseResolutions(); return { status: "up-to-date", commit: byId.get(target)!, base: source }; }
      if (target === null || ancestry(byId, source).has(target)) {
        refuseResolutions();
        repo.branches[input.target] = source;
        return { status: "fast-forward", commit: sourceCommit, base: target };
      }
      if (typeof input.message !== "string" || !input.message.trim() || input.message.length > 4000) fail("invalid", "Merge message required (up to 4000 characters)");
      const base = mergeBase(byId, target, source!);
      const baseTree = base ? byId.get(base)!.tree : {};
      const ours = byId.get(target)!.tree; const theirs = sourceCommit.tree;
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
      const data = { parent: target, tree, author: cid, message: input.message, at: this.#at(), merged: source! };
      const commit: Commit = { ...data, id: commitHash(data) };
      if (!repo.commits.some(c => c.id === commit.id)) repo.commits.push(commit);
      repo.branches[input.target] = commit.id;
      return { status: "merged", commit, base, textMerged, resolved };
    }, repoId);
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
   * Literal search over the default branch of every repository in this organization (code-search.ts). Reader
   * role or above. Only this organization's repositories are passed in, so no other tenant can appear in results.
   */
  searchCode(cid: string, orgId: string, query: string, limit = CODE_SEARCH_MAX_MATCHES): CodeSearchResult {
    return this.#run(cid, orgId, "repo:read", "search.code", (org): CodeSearchResult => {
      const problem = codeSearchQueryError(query);
      if (problem !== null) fail("invalid", problem);
      if (!Number.isInteger(limit) || limit < 1 || limit > CODE_SEARCH_MAX_MATCHES) fail("invalid", `limit must be 1-${CODE_SEARCH_MAX_MATCHES}`);
      return searchDefaultBranches(org.repositories, query as string, limit);
    });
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
  /**
   * Item 8: store a SARIF 2.1.0 code-scanning upload for one commit of this repository. Writers only. The
   * findings live in the organization's encrypted snapshot; the audit records the upload, not the content.
   */
  uploadCodeScan(cid: string, orgId: string, repoId: string, commitId: string, sarif: string) {
    return this.#run(cid, orgId, "repo:write", "code-scan.upload", org => {
      const repo = this.#repo(org, repoId);
      this.#commit(repo, commitId);
      let findings;
      try { findings = parseSarif(sarif); } catch (err) {
        if (err instanceof CodeScanError) fail("invalid", err.message);
        throw err;
      }
      const at = this.#at();
      const record = codeScanRecord(commitId, at, findings);
      repo.codeScans = [...(repo.codeScans ?? []), record].slice(-CODE_SCAN_RECORDS);
      // The upload also sets the code-scanning gate on the commit, so a PR can require it.
      const gate = codeScanStatus(record.counts, record.total);
      this.#pushStatus(repo, { commit: commitId, context: CODE_SCANNING_CONTEXT, state: gate.state, description: gate.description, at });
      return { commit: record.commit, tools: record.tools, counts: record.counts, total: record.total, truncated: record.truncated, status: gate.state };
    }, repoId);
  }
  /** Stored code-scanning uploads for a repository, optionally only those for one commit. Readers. */
  codeScans(cid: string, orgId: string, repoId: string, commitId?: string) {
    return this.#run(cid, orgId, "repo:read", "code-scan.read", org => {
      const repo = this.#repo(org, repoId);
      return (repo.codeScans ?? []).filter(r => commitId === undefined || r.commit === commitId);
    }, repoId);
  }
  /**
   * Reports a named status (CI job, external check) on a commit. Writers only. Context and description are
   * validated; the newest status per context is what the rollup reads.
   */
  setCommitStatus(cid: string, orgId: string, repoId: string, commitId: string, input: { context: unknown; state: unknown; description?: unknown }) {
    return this.#run(cid, orgId, "repo:write", "commit-status.set", org => {
      const repo = this.#repo(org, repoId);
      this.#commit(repo, commitId);
      let status;
      try {
        status = { commit: commitId, context: validStatusContext(input.context), state: validStatusState(input.state), description: cleanStatusDescription(input.description), at: this.#at() };
      } catch (err) {
        if (err instanceof CommitStatusError) fail("invalid", err.message);
        throw err;
      }
      this.#pushStatus(repo, status);
      this.#emit(org, "commit_status", { repository: repo.id, commit: commitId, context: status.context, state: status.state }, this.#at());
      return status;
    }, repoId);
  }
  /**
   * The statuses for one commit (newest per context) and their rollup. With `required`, only those contexts
   * decide the rollup; a required context with no status is pending. Readers.
   */
  commitStatuses(cid: string, orgId: string, repoId: string, commitId: string, required?: readonly string[]) {
    return this.#run(cid, orgId, "repo:read", "commit-status.read", org => {
      const repo = this.#repo(org, repoId);
      this.#commit(repo, commitId);
      const statuses = latestStatuses(repo.statuses ?? [], commitId);
      return { commit: commitId, statuses, state: commitRollup(statuses, required) };
    }, repoId);
  }
  /**
   * Writes a workflow secret (repository administrators). The value is stored in the encrypted snapshot and is
   * never returned. The audit entry names the secret, never the value.
   */
  setSecret(cid: string, orgId: string, repoId: string, name: unknown, value: unknown): SecretSummary {
    const secretName = validSecretName(name);
    return this.#run(cid, orgId, "repo:admin", `secret.set:${secretName}`, org => {
      const repo = this.#repo(org, repoId);
      const at = this.#at();
      repo.secrets = putSecret(repo.secrets, { name: secretName, value: validSecretValue(value), updatedAt: at });
      return { name: secretName, updatedAt: at };
    }, repoId);
  }
  /** Deletes a workflow secret (repository administrators). */
  deleteSecret(cid: string, orgId: string, repoId: string, name: unknown): { name: string } {
    const secretName = validSecretName(name);
    return this.#run(cid, orgId, "repo:admin", `secret.delete:${secretName}`, org => {
      const repo = this.#repo(org, repoId);
      if (!(repo.secrets ?? []).some(s => s.name === secretName)) fail("not_found", "Secret not found");
      repo.secrets = repo.secrets!.filter(s => s.name !== secretName);
      if (repo.secrets.length === 0) delete repo.secrets;
      return { name: secretName };
    }, repoId);
  }
  /** Secret names and when they were last written (readers). Values are never listed. */
  secrets(cid: string, orgId: string, repoId: string): SecretSummary[] {
    return this.#run(cid, orgId, "repo:read", "secret.list", org => secretSummaries(this.#repo(org, repoId).secrets), repoId);
  }
  /** Creates a release on an existing tag (writers). One release per tag; the tag itself is not changed. */
  createRelease(cid: string, orgId: string, repoId: string, input: { tag: unknown; name: unknown; body?: unknown; prerelease?: unknown }) {
    const tag = typeof input.tag === "string" ? input.tag : fail("invalid", "Tag required");
    const text = validReleaseText(input.name, input.body ?? "");
    if (typeof input.prerelease !== "undefined" && typeof input.prerelease !== "boolean") fail("invalid", "prerelease must be true or false");
    return this.#run(cid, orgId, "repo:write", `release.create:${tag}`, org => {
      const repo = this.#repo(org, repoId);
      if (!own(repo.tags, tag)) fail("not_found", "Tag not found");
      const releases = repo.releases ?? [];
      if (releases.some(r => r.tag === tag)) fail("conflict", "A release already exists for this tag");
      if (releases.length >= RELEASES_PER_REPOSITORY) fail("capacity", `A repository holds at most ${RELEASES_PER_REPOSITORY} releases`);
      const at = this.#at();
      const release: StoredRelease = { id: randomUUID(), tag, name: text.name, body: text.body, prerelease: input.prerelease === true, createdBy: cid, createdAt: at, updatedAt: at, assets: [] };
      repo.releases = [...releases, release];
      return releaseSummary(release);
    }, repoId);
  }
  /** Changes a release's name, notes or prerelease flag (writers). The tag cannot change. */
  updateRelease(cid: string, orgId: string, repoId: string, releaseId: string, input: { name?: unknown; body?: unknown; prerelease?: unknown }) {
    return this.#run(cid, orgId, "repo:write", `release.update:${releaseId}`, org => {
      const repo = this.#repo(org, repoId);
      const release = (repo.releases ?? []).find(r => r.id === releaseId) ?? fail("not_found", "Release not found");
      const text = validReleaseText(input.name ?? release.name, input.body ?? release.body);
      if (input.prerelease !== undefined && typeof input.prerelease !== "boolean") fail("invalid", "prerelease must be true or false");
      Object.assign(release, { name: text.name, body: text.body, prerelease: input.prerelease ?? release.prerelease, updatedAt: this.#at() });
      return releaseSummary(release);
    }, repoId);
  }
  /** Deletes a release and its assets (writers). Asset bytes stay only while a commit or another release still uses them. */
  deleteRelease(cid: string, orgId: string, repoId: string, releaseId: string) {
    return this.#run(cid, orgId, "repo:write", `release.delete:${releaseId}`, org => {
      const repo = this.#repo(org, repoId);
      const releases = repo.releases ?? [];
      const release = releases.find(r => r.id === releaseId) ?? fail("not_found", "Release not found");
      repo.releases = releases.filter(r => r.id !== releaseId);
      if (repo.releases.length === 0) delete repo.releases;
      const used = new Set<string>(repo.releases?.flatMap(r => r.assets.map(a => a.object)) ?? []);
      for (const c of repo.commits) for (const id of Object.values(c.tree)) used.add(id);
      for (const a of release.assets) if (!used.has(a.object)) delete repo.objects[a.object];
      return { id: releaseId };
    }, repoId);
  }
  /** Releases with their assets (readers). Asset bytes are not included. */
  releases(cid: string, orgId: string, repoId: string) {
    return this.#run(cid, orgId, "repo:read", "release.list", org => (this.#repo(org, repoId).releases ?? []).map(releaseSummary), repoId);
  }
  /** Adds an asset to a release (writers). Duplicate names are refused; the bytes are stored by their SHA-256. */
  uploadReleaseAsset(cid: string, orgId: string, repoId: string, releaseId: string, name: unknown, content: unknown) {
    const assetName = validAssetName(name);
    const bytes = decodeAssetContent(content);
    return this.#run(cid, orgId, "repo:write", `release.asset:${releaseId}:${assetName}`, org => {
      const repo = this.#repo(org, repoId);
      const release = (repo.releases ?? []).find(r => r.id === releaseId) ?? fail("not_found", "Release not found");
      if (release.assets.some(a => a.name === assetName)) fail("conflict", "An asset with this name already exists");
      if (release.assets.length >= RELEASE_ASSETS_PER_RELEASE) fail("capacity", `A release holds at most ${RELEASE_ASSETS_PER_RELEASE} assets`);
      const digest = hashBytes(bytes);
      repo.objects[digest] = Buffer.from(bytes).toString("base64");
      const at = this.#at();
      const asset: StoredAsset = { id: randomUUID(), name: assetName, size: bytes.length, sha256: digest, object: digest, uploadedAt: at };
      release.assets.push(asset);
      release.updatedAt = at;
      return { id: asset.id, name: asset.name, size: asset.size, sha256: asset.sha256, uploadedAt: at };
    }, repoId);
  }
  /** Downloads one release asset as base64 (readers). The digest is checked against the stored bytes first. */
  releaseAsset(cid: string, orgId: string, repoId: string, releaseId: string, assetId: string) {
    return this.#run(cid, orgId, "repo:read", "release.download", org => {
      const repo = this.#repo(org, repoId);
      const release = (repo.releases ?? []).find(r => r.id === releaseId) ?? fail("not_found", "Release not found");
      const asset = release.assets.find(a => a.id === assetId) ?? fail("not_found", "Asset not found");
      const bytes = Buffer.from(repo.objects[asset.object] ?? fail("not_found", "Asset not found"), "base64");
      if (hashBytes(bytes) !== asset.sha256) fail("integrity", "Stored asset failed its integrity check");
      return { name: asset.name, size: asset.size, sha256: asset.sha256, content: bytes.toString("base64"), encoding: "base64" };
    }, repoId);
  }
  /**
   * Publishes one immutable package version (writers). npm names must be scoped to this organization's slug. The bytes
   * are stored in the organization's own object map under their SHA-256; the integrity string is fixed at publish time.
   */
  publishPackage(cid: string, orgId: string, input: { kind: unknown; name: unknown; version: unknown; content: unknown }) {
    const kind = validPackageKind(input.kind);
    const name = validPackageName(orgId, kind, input.name, true);
    const version = validPackageVersion(input.version);
    const bytes = decodeAssetContent(input.content);
    checkPackageBytes(kind, bytes);
    return this.#run(cid, orgId, "repo:write", `package.publish:${kind}:${name}@${version}`, org => {
      const packages = org.packages ?? [];
      let pkg = findPackage(packages, kind, name);
      policy(() => assertCanAddVersion(pkg, version));
      if (!pkg) {
        if (packages.length >= PACKAGES_PER_ORG) fail("capacity", `An organization holds at most ${PACKAGES_PER_ORG} packages`);
        pkg = { kind, name, versions: [] };
        packages.push(pkg);
      }
      const digest = hashBytes(bytes);
      const objects = org.packageObjects ?? {};
      objects[digest] = Buffer.from(bytes).toString("base64");
      const at = this.#at();
      const stored: StoredPackageVersion = { version, integrity: integrityDigest(bytes), size: bytes.length, object: digest, publishedBy: cid, publishedAt: at };
      pkg.versions.push(stored);
      org.packages = packages;
      org.packageObjects = objects;
      return { kind, name, ...packageVersionSummary(stored) };
    });
  }
  /** Lists packages and their versions for one kind, or all kinds (readers). Bytes are not included. */
  packages(cid: string, orgId: string, kind?: unknown) {
    const wanted = kind === undefined ? undefined : validPackageKind(kind);
    return this.#run(cid, orgId, "repo:read", "package.list", org => (org.packages ?? []).filter(p => wanted === undefined || p.kind === wanted).map(packageSummary));
  }
  /**
   * The npm packument for one npm package (readers). `origin` is the public origin the tarball URLs are built from; it
   * comes from the host configuration, never from a Host header. Only the caller's own organization is read.
   */
  npmPackument(cid: string, orgId: string, name: unknown, origin: string) {
    const n = validPackageName(orgId, "npm", name, false);
    if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$|^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin)) {
      fail("invalid", "origin must be an https origin, or http for localhost");
    }
    return this.#run(cid, orgId, "repo:read", `package.packument:npm:${n}`, org => {
      const pkg = findPackage(org.packages ?? [], "npm", n) ?? fail("not_found", "Package not found");
      return npmPackument(n, pkg.versions, origin);
    });
  }
  /** Downloads one package version as base64 (readers). The stored bytes are checked against the digest and integrity first. */
  packageFile(cid: string, orgId: string, kind: unknown, name: unknown, version: unknown) {
    const k = validPackageKind(kind);
    const n = validPackageName(orgId, k, name, false);
    const v = validPackageVersion(version);
    return this.#run(cid, orgId, "repo:read", `package.download:${k}:${n}@${v}`, org => {
      const pkg = findPackage(org.packages ?? [], k, n) ?? fail("not_found", "Package not found");
      const stored = pkg.versions.find(x => x.version === v) ?? fail("not_found", "Version not found");
      const encoded = org.packageObjects?.[stored.object] ?? fail("not_found", "Package bytes not found");
      const bytes = Buffer.from(encoded, "base64");
      verifyStoredPackageBytes(stored, bytes);
      return { kind: k, name: n, version: v, size: stored.size, integrity: stored.integrity, sha256: stored.object, content: bytes.toString("base64"), encoding: "base64" };
    });
  }
  /**
   * Deletes one version (administrators). The version's bytes are removed unless another version of any package still
   * uses the same digest. A package with no versions left is removed too. The audit entry keeps the coordinates only.
   */
  deletePackageVersion(cid: string, orgId: string, kind: unknown, name: unknown, version: unknown) {
    const k = validPackageKind(kind);
    const n = validPackageName(orgId, k, name, false);
    const v = validPackageVersion(version);
    return this.#run(cid, orgId, "repo:admin", `package.delete:${k}:${n}@${v}`, org => {
      const packages = org.packages ?? [];
      const pkg = findPackage(packages, k, n) ?? fail("not_found", "Package not found");
      const stored = pkg.versions.find(x => x.version === v) ?? fail("not_found", "Version not found");
      pkg.versions = pkg.versions.filter(x => x.version !== v);
      org.packages = packages.filter(p => p.versions.length > 0);
      const used = new Set(org.packages.flatMap(p => p.versions.map(x => x.object)));
      if (!used.has(stored.object) && org.packageObjects) delete org.packageObjects[stored.object];
      return { kind: k, name: n, version: v };
    });
  }
  /**
   * Item 8: dependency alerts for the `package-lock.json` at one commit, matched against the advisory list the
   * operator loaded (`LabyrinthOptions.advisories`). Labyrinth never fetches advisories. With no list configured the
   * answer says so (`advisorySource: "none"`) instead of reporting a clean repository. Readers.
   */
  dependencyAlerts(cid: string, orgId: string, repoId: string, commitId: string) {
    return this.#run(cid, orgId, "repo:read", "dependency-alerts.read", org => {
      const repo = this.#repo(org, repoId);
      const c = this.#commit(repo, commitId);
      const lockPath = "package-lock.json";
      if (!own(c.tree, lockPath)) fail("not_found", "No package-lock.json at this commit");
      const bytes = Buffer.from(repo.objects[c.tree[lockPath]], "base64");
      if (hashBytes(bytes) !== c.tree[lockPath]) fail("integrity", "Object hash mismatch");
      let locked;
      try { locked = lockedPackagesFromPackageLock(bytes.toString("utf8")); } catch (err) {
        if (err instanceof DependencyAlertError) fail("invalid", err.message);
        throw err;
      }
      const advisories = this.#opts.advisories ?? [];
      return {
        commit: commitId,
        advisorySource: advisories.length > 0 ? "configured" as const : "none" as const,
        lockedPackages: locked.length,
        alerts: dependencyAlerts(locked, advisories),
      };
    }, repoId);
  }
  /** Queues one delivery per endpoint subscribed to `event`. Only event metadata is queued, never file content. */
  #emit(org: Organization, event: WebhookEvent, data: Record<string, string>, now: string) {
    const hooks = (org.webhooks ?? []).filter(h => h.events.includes(event));
    if (hooks.length === 0) return;
    const added: PendingWebhookDelivery[] = hooks.map(h => ({
      id: randomUUID(), hookId: h.id, event, data, attempts: 0, nextAt: now, createdAt: now,
    }));
    org.webhookQueue = appendPendingDeliveries(org.webhookQueue ?? [], added);
  }
  #pushStatus(repo: Repository, status: StoredCommitStatus) {
    repo.statuses = [...(repo.statuses ?? []), status].slice(-COMMIT_STATUS_MAX);
  }
  /**
   * SYSTEM ENTRY POINT, not exposed over HTTP. Deliveries due at `nowMs` across all organizations, each with the
   * endpoint and signing secret the sender needs. The caller must treat secrets as server-side only.
   */
  dueWebhookDeliveries(nowMs: number, limit = 50) {
    const out: { orgId: string; delivery: PendingWebhookDelivery; url: string; secret: string }[] = [];
    for (const org of this.#orgs) {
      for (const d of org.webhookQueue ?? []) {
        if (out.length >= limit) return out;
        if (Date.parse(d.nextAt) > nowMs) continue;
        const hook = (org.webhooks ?? []).find(h => h.id === d.hookId);
        if (!hook) continue;
        out.push({ orgId: org.id, delivery: structuredClone(d), url: hook.url, secret: hook.secret });
      }
    }
    return out;
  }
  /**
   * SYSTEM ENTRY POINT, not exposed over HTTP. Records one attempt. Success or a non-retryable answer removes the item;
   * a retryable failure reschedules it with the policy delay, or removes it when no attempts remain.
   */
  recordWebhookAttempt(orgId: string, deliveryId: string, outcome: AttemptOutcome, nowMs: number): "delivered" | "rescheduled" | "dropped" | "missing" {
    const current = this.#orgs.find(o => o.id === orgId);
    if (!current || !(current.webhookQueue ?? []).some(d => d.id === deliveryId)) return "missing";
    const org = structuredClone(current);
    const queue = org.webhookQueue ?? [];
    const item = queue.find(d => d.id === deliveryId)!;
    let result: "delivered" | "rescheduled" | "dropped";
    if (outcome.ok) {
      org.webhookQueue = queue.filter(d => d.id !== deliveryId); result = "delivered";
    } else {
      const attempts = item.attempts + 1;
      const delay = outcome.retryable ? nextRetryDelayMs(attempts) : null;
      if (delay === null) {
        org.webhookQueue = queue.filter(d => d.id !== deliveryId); result = "dropped";
      } else {
        item.attempts = attempts; item.nextAt = new Date(nowMs + delay).toISOString(); result = "rescheduled";
      }
    }
    this.#save(org);
    return result;
  }
  /**
   * Registers a webhook endpoint for this organization (administrators). The URL must pass the delivery policy
   * (public HTTPS). The signing secret is generated here and returned once; later listings never include it.
   */
  createWebhook(cid: string, orgId: string, input: { url: unknown; events: unknown }) {
    return this.#run(cid, orgId, "repo:admin", "webhook.create", org => {
      let url: string, events: ReturnType<typeof validWebhookEvents>;
      try {
        url = validWebhookUrl(input?.url);
        events = validWebhookEvents(input?.events);
      } catch (err) {
        if (err instanceof WebhookAdminError) fail("invalid", err.message);
        throw err;
      }
      const hooks = org.webhooks ?? [];
      if (hooks.length >= WEBHOOK_MAX_PER_ORG) fail("capacity", `An organization may register at most ${WEBHOOK_MAX_PER_ORG} webhooks`);
      if (hooks.some(h => h.url === url)) fail("conflict", "A webhook for this URL already exists");
      const hook: StoredWebhook = { id: newWebhookId(), url, events, secret: newWebhookSecret(), createdAt: this.#at() };
      org.webhooks = [...hooks, hook];
      return { hook: publicWebhook(hook), secret: hook.secret };
    });
  }
  /** Webhook endpoints of this organization, without secrets (administrators). */
  webhooks(cid: string, orgId: string) {
    return this.#run(cid, orgId, "repo:admin", "webhook.read", org => (org.webhooks ?? []).map(publicWebhook));
  }
  /** Removes a webhook endpoint (administrators). Its secret is discarded with it. */
  deleteWebhook(cid: string, orgId: string, hookId: unknown) {
    return this.#run(cid, orgId, "repo:admin", `webhook.delete:${typeof hookId === "string" ? hookId : "invalid"}`, org => {
      if (typeof hookId !== "string" || !hookId) fail("invalid", "Webhook id required");
      const hooks = org.webhooks ?? [];
      if (!hooks.some(h => h.id === hookId)) fail("not_found", "Webhook not found");
      org.webhooks = hooks.filter(h => h.id !== hookId);
      org.webhookQueue = (org.webhookQueue ?? []).filter(d => d.hookId !== hookId);
      return { deleted: true as const, id: hookId };
    });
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
