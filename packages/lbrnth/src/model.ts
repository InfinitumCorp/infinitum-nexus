import type { LabyrinthLimits } from "./limits.ts";
/** Labyrinth — Infinitum Corporation®. No client repository is public. */
export const LBRNTH = Object.freeze({ id: "LBRNTH", name: "Labyrinth", wordmark: "Labyrinth *LBRNTH", publisher: "Infinitum Corporation®" } as const);
export type Role = "owner" | "admin" | "writer" | "reader";
export type Scope = "repo:read" | "repo:write" | "repo:admin";
export interface Member { cid: string; role: Role }
export interface Commit {
  id: string; parent: string | null; tree: Record<string, string>; author: string; message: string; at: string;
  /** Second parent of a merge commit (the merged branch head). Absent on ordinary commits. */
  merged?: string;
}
/**
 * Who can see a repository. New repositories are `private`. `internal` and `public` are stored and audited here;
 * this build serves reads only to authenticated members of the owning organization, so neither value grants anonymous
 * or cross-organization access yet.
 */
export type Visibility = "private" | "internal" | "public";
export interface Repository {
  id: string; name: string; visibility: Visibility; createdAt: string;
  branches: Record<string, string | null>; tags: Record<string, string>;
  /** Branches that refuse direct commits and deletion; they change only by merge. Absent means none. */
  protectedBranches?: string[];
  commits: Commit[]; objects: Record<string, string>;
  /** Pull requests in number order. Absent on repositories that never had one. */
  pulls?: PullRequest[];
  /** Last number handed out to a pull request or an issue (one shared sequence per repository); the next gets this + 1. */
  pullNumber?: number;
  /** Issues in number order. Absent on repositories that never had one. Numbers are shared with pull requests. */
  issues?: Issue[];
  /** Labels defined on this repository (names are unique, compared case-insensitively). */
  labels?: Label[];
  /** Milestones defined on this repository. */
  milestones?: Milestone[];
  /** Members who starred the repository (client ids). Absent means none. */
  stars?: string[];
  /** Members who watch the repository for activity (client ids). Absent means none. */
  watchers?: string[];
  /** Id of the repository this one was forked from, in the same organization. Absent on repositories created directly. */
  forkOf?: string;
  /** Wiki pages of this repository (slug is unique). Absent when the repository has no wiki pages. */
  wiki?: WikiPage[];
}
/** One wiki revision. Revisions are kept in order and never edited. */
export interface WikiRevision { revision: number; cid: string; at: string; title: string; body: string }
export interface WikiPage {
  slug: string; title: string; body: string;
  createdAt: string; updatedAt: string; updatedBy: string;
  /** Revision number of the current body (1 for a new page). */
  revision: number;
  /** Earlier and current revisions, oldest first. */
  history: WikiRevision[];
}
export type IssueState = "open" | "closed";
export type IssueCloseReason = "completed" | "not_planned";
export interface IssueComment { id: number; cid: string; body: string; at: string; updatedAt?: string }
export interface Issue {
  number: number; title: string; body: string; author: string;
  state: IssueState; closeReason?: IssueCloseReason;
  labels: string[];
  /** Milestone title, or absent. Milestones are referenced by title so renames are an explicit edit. */
  milestone?: string;
  assignees: string[];
  createdAt: string; updatedAt: string; closedAt?: string;
  /** Pull request that closed this issue, when a merge's closing keyword named it. */
  closedByPull?: number;
  comments: IssueComment[];
}
export interface Label { name: string; color: string; description: string }
export interface Milestone { title: string; description: string; state: "open" | "closed"; dueOn?: string; createdAt: string }
/** open -> closed (closed without merging) or merged. A closed or merged PR is final. */
export type PullRequestState = "open" | "closed" | "merged";
export type ReviewState = "approved" | "changes_requested" | "commented";
export interface PullReview { cid: string; state: ReviewState; body: string; at: string }
export interface PullRequest {
  number: number; title: string; body: string; author: string;
  /** Branch that receives the change. */
  base: string;
  /** Branch whose head is proposed. It is read live: new commits on it show up in the PR. */
  head: string;
  draft: boolean; state: PullRequestState;
  createdAt: string; updatedAt: string; closedAt?: string;
  /** Set when merged: the commit now at the head of `base`, and the method used. */
  mergedCommit?: string; mergeMethod?: PullMergeMethod;
  /** Every review in order. The latest review per reviewer decides approval. */
  reviews: PullReview[];
  /** Inline comments on a file at the pull request head. Absent until the first one. */
  comments?: PullComment[];
}
/** A comment anchored to one line of one file at the head of a pull request. Comments are never deleted. */
export interface PullComment { id: number; cid: string; path: string; line: number; body: string; at: string; resolved: boolean; replies?: PullCommentReply[] }
/** A reply in the thread of one inline comment. Numbered per comment; replies are never edited or deleted. */
export interface PullCommentReply { id: number; cid: string; body: string; at: string }
/** merge: merge commit (or fast-forward when possible); squash: one commit on base; rebase: fast-forward only. */
export type PullMergeMethod = "merge" | "squash" | "rebase";
export interface AuditEntry {
  sequence: number; actor: string; action: string; repoId?: string; at: string;
  previous: string | null; hash: string;
}
export interface Organization {
  id: string; name: string; members: Member[]; repositories: Repository[]; audit: AuditEntry[];
}
/** Synchronous, atomic whole-snapshot storage. A rejected save MUST leave the old snapshot intact. */
export interface LabyrinthStorage { load(): Organization[]; save(orgs: Organization[]): void }
export class MemoryStorage implements LabyrinthStorage {
  #state: Organization[] = [];
  load() { return structuredClone(this.#state); }
  save(orgs: Organization[]) { this.#state = structuredClone(orgs); }
}
export class LabyrinthError extends Error {
  readonly code: "forbidden" | "not_found" | "invalid" | "conflict" | "integrity" | "capacity";
  constructor(code: LabyrinthError["code"], message: string) { super(message); this.code = code; }
}
export interface LabyrinthOptions {
  /** Use cid.syncView().can (synchronous; an async answer is treated as a refusal). CID identity must come from a verified session, never request JSON. */
  can(cid: string, product: "LBRNTH", scope: Scope): boolean;
  /** Trusted billing/plan authority, independent of CID user-consent grants. Deny by default. */
  entitled(orgId: string, product: "LBRNTH"): boolean;
  /** Trusted org directory: may this CID provision THIS existing client organization? */
  canProvision(cid: string, orgId: string): boolean;
  storage?: LabyrinthStorage;
  clock?: () => Date;
  /** Optional lower per-client quotas. Values cannot exceed the package hard ceilings. */
  limits?: Partial<LabyrinthLimits>;
  /**
   * Exact browser origins allowed to call a host that exposes Labyrinth.
   * Defaults to the Cumulus://ID, Cloud and Mail origins. "*" is rejected.
   */
  corsOrigins?: readonly string[];
}
export interface MergeInput {
  /** Branch whose head is merged in. */
  source: string;
  /** Branch that receives the merge. */
  target: string;
  /** Mandatory compare-and-swap on the target head. */
  expectedHead: string | null;
  /** Message for a merge commit (unused for a fast-forward). */
  message: string;
  /**
   * Choices for paths an earlier attempt reported as conflicts: keep one side, new content, or null to delete.
   * Only conflicting paths may be named; any conflict left unresolved still returns "conflict".
   */
  resolutions?: Record<string, MergeResolution>;
}
export type MergeResolution = string | Uint8Array | null | { take: "target" | "source" };
/**
 * "up-to-date": target already contains source; nothing written.
 * "fast-forward": target moved to the source head; no new commit.
 * "merged": a new merge commit with parent = target head and merged = source head.
 * "conflict": nothing written; the paths both branches changed differently since the merge base
 *   (overlapping text edits, binary edits, or an edit on one side and a deletion on the other).
 */
export type MergeResult =
  | { status: "up-to-date" | "fast-forward"; commit: Commit; base: string | null }
  /** `textMerged`: text files both branches edited, combined line by line without overlap. */
  | { status: "merged"; commit: Commit; base: string | null; textMerged: string[]; resolved: string[] }
  | { status: "conflict"; conflicts: string[]; base: string | null };
export interface RevertInput {
  /** Branch that receives the revert commit. */
  branch: string;
  /** The (non-merge) commit whose changes are undone; it must be part of the branch. */
  commit: string;
  /** Mandatory compare-and-swap on the branch head. */
  expectedHead: string | null;
  /** Defaults to `Revert "<message of the commit>"`. */
  message?: string;
}
/** "reverted": a new commit with the branch head as parent. "conflict": nothing written; paths edited since in a way that cannot be combined. */
export type RevertResult =
  | { status: "reverted"; commit: Commit; textMerged: string[] }
  | { status: "conflict"; conflicts: string[] };
export interface RenameInput {
  /** Branch that receives the rename commit. */
  branch: string;
  /** An existing file path, or a folder: every path under `from/` moves. */
  from: string;
  /** New path (or folder). Nothing at or under it may exist already, and a folder cannot move into itself. */
  to: string;
  /** Mandatory compare-and-swap on the branch head. */
  expectedHead: string | null;
  /** Defaults to `Rename <from> to <to>`. */
  message?: string;
}
/** One new commit whose tree only moves paths; file contents are untouched. */
export interface RenameResult { commit: Commit; moved: number }
export interface RestoreInput {
  /** Branch that receives the restore commit. */
  branch: string;
  /** The version whose copy of `path` is brought back. Any retained commit of the repository. */
  commit: string;
  /** A file path, or a folder: every path under `path/` is restored. A path absent from `commit` is removed from the branch. */
  path: string;
  /** Mandatory compare-and-swap on the branch head. */
  expectedHead: string | null;
  /** Defaults to `Restore <path> from <short commit id>`. */
  message?: string;
}
/** One new commit; `restored` paths take the old content, `removed` paths did not exist in that version. */
export interface RestoreResult { commit: Commit; restored: number; removed: number }
export interface CherryPickInput {
  /** Branch that receives the copied changes. */
  branch: string;
  /** The (non-merge) commit to copy; it may live on any branch but must not already be part of the target branch. */
  commit: string;
  /** Mandatory compare-and-swap on the target branch head. */
  expectedHead: string | null;
  /** Defaults to the message of the copied commit. */
  message?: string;
}
/** "picked": a new commit with the branch head as parent. "conflict": nothing written. */
export type CherryPickResult =
  | { status: "picked"; commit: Commit; textMerged: string[] }
  | { status: "conflict"; conflicts: string[] };
export interface CommitInput {
  branch: string;
  /** Mandatory compare-and-swap: null for the initial commit. Prevents lost updates. */
  expectedHead: string | null;
  message: string;
  /** UTF-8 text or bytes; null deletes a path. Paths are logical, never filesystem paths. */
  changes: Record<string, string | Uint8Array | null>;
}
