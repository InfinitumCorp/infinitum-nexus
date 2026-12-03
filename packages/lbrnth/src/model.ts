import type { LabyrinthLimits } from "./limits.ts";
import type { CodeScanRecord } from "./code-scanning.ts";
import type { StoredCommitStatus } from "./commit-status.ts";
import type { Advisory } from "./dependency-alerts.ts";
import type { PendingWebhookDelivery, StoredWebhook } from "./webhook-admin.ts";
import type { StoredPackage } from "./package-registry.ts";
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
import type { StoredSecret } from "./secrets.ts";
import type { StoredRelease } from "./releases.ts";

export interface Repository {
  id: string; name: string; visibility: "private"; createdAt: string;
  branches: Record<string, string | null>; tags: Record<string, string>;
  /** Branches that refuse direct commits and deletion; they change only by merge. Absent means none. */
  protectedBranches?: string[];
  /** Code-scanning uploads (item 8), newest last, capped at CODE_SCAN_RECORDS. Absent means none. */
  codeScans?: CodeScanRecord[];
  /** Commit statuses (CI results and the code-scanning gate), newest last, capped at COMMIT_STATUS_MAX. */
  statuses?: StoredCommitStatus[];
  /** Workflow secrets (secrets.ts). Values never leave the service; the list shows names only. Absent means none. */
  secrets?: StoredSecret[];
  /** Releases on existing tags with their assets (releases.ts). Absent means none. */
  releases?: StoredRelease[];
  commits: Commit[]; objects: Record<string, string>;
}
export interface AuditEntry {
  sequence: number; actor: string; action: string; repoId?: string; at: string;
  previous: string | null; hash: string;
}
export interface Organization {
  id: string; name: string; members: Member[]; repositories: Repository[]; audit: AuditEntry[];
  /** Webhook endpoints for this organization (webhook-admin.ts). Stored inside the encrypted snapshot. */
  webhooks?: StoredWebhook[];
  /** Deliveries waiting for an attempt (see webhook-admin.ts). Stored inside the encrypted snapshot. */
  webhookQueue?: PendingWebhookDelivery[];
  /** Packages registry (package-registry.ts). Versions are immutable; stored inside the encrypted snapshot. */
  packages?: StoredPackage[];
  /** Package bytes by SHA-256 hex, base64 encoded. Owned by this organization only. */
  packageObjects?: Record<string, string>;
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
  /**
   * Item 8: advisories the operator loaded from a trusted source (a vetted feed or a reviewed file). Labyrinth
   * never fetches them. Each entry is validated when the service starts. Empty or unset = no advisory source.
   */
  advisories?: readonly Advisory[];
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
