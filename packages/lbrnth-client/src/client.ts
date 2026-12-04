/** Browser/Worker-safe client. Never accepts CID/org claims as authentication. */
export interface RepositoryInfo { id: string; name: string; visibility: "private" | "internal" | "public"; branches: Record<string, string | null>; tags: Record<string, string>; protectedBranches?: string[] }
export interface ArtifactCommit { id: string; parent: string | null; tree: Record<string, string>; author: string; message: string; at: string; merged?: string }
export interface CompareResult { base: string | null; head: string | null; mergeBase: string | null; ahead: ArtifactCommit[]; aheadTotal: number; behind: number; truncated: boolean }
export type MergeResult =
  | { status: "up-to-date" | "fast-forward"; commit: ArtifactCommit; base: string | null }
  | { status: "merged"; commit: ArtifactCommit; base: string | null; textMerged: string[]; resolved: string[] }
  | { status: "conflict"; conflicts: string[]; base: string | null };
export type CherryPickResult =
  | { status: "picked"; commit: ArtifactCommit; textMerged: string[] }
  | { status: "conflict"; conflicts: string[] };
export type RevertResult =
  | { status: "reverted"; commit: ArtifactCommit; textMerged: string[] }
  | { status: "conflict"; conflicts: string[] };
export interface EncodedArtifact { content: string; encoding: "utf-8" | "base64" }
/** For a conflicting path: keep one branch's version, new text/encoded content, or null to delete. */
export type MergeResolution = string | EncodedArtifact | null | { take: "target" | "source" };
export type ArtifactChanges = Record<string, string | EncodedArtifact | null>;
export type RepositoryRole = "owner" | "admin" | "writer" | "reader";
export interface RepositoryMember { cid: string; role: RepositoryRole }
export interface RepositoryAuditEntry { sequence: number; actor: string; action: string; repoId?: string; at: string; previous: string | null; hash: string }
export type PullRequestState = "open" | "closed" | "merged" | "all";
export type IssueState = "open" | "closed" | "all";
export type ReviewState = "approved" | "changes_requested" | "commented";
export type MergeMethod = "merge" | "squash" | "rebase";
export type CloseReason = "completed" | "not_planned";
/** Pull request and issue records as the server returns them (fields the client reads are typed; the rest pass through). */
export interface PullRequest { number: number; title: string; state: string; draft?: boolean; base: string; head: string; [key: string]: unknown }
export interface Issue { number: number; title: string; state: string; labels?: string[]; assignees?: string[]; milestone?: string | null; [key: string]: unknown }
export interface IssueLabel { name: string; color?: string; description?: string }
export interface CodeOwnerGap { path: string; owners: string[]; approved: boolean; [key: string]: unknown }
export interface IssueMilestone { title: string; description?: string; dueOn?: string; [key: string]: unknown }
export interface WikiPageSummary { slug: string; title: string; revision: number; updatedAt: string; updatedBy: string; [key: string]: unknown }
export interface WikiPage extends WikiPageSummary { body: string; history: Array<{ revision: number; cid: string; at: string; title: string; body: string }> }
export interface RepositorySession { cid: string; organization: { id: string; name: string; admin: boolean } | null; scopes: string[]; delegated: boolean }
export type LabyrinthCommand =
  | { action: "commit"; repo: string; changes: ArtifactChanges; expectedHead: string | null; message: string; branch?: string }
  | { action: "organization"; name: string }
  | { action: "session" }
  | { action: "branch"; repo: string; name: string; from: string | null }
  | { action: "protect-branch"; repo: string; name: string; protect: boolean }
  | { action: "rename-branch"; repo: string; name: string; to: string; expectedHead: string | null }
  | { action: "delete-branch"; repo: string; name: string; expectedHead: string | null }
  | { action: "tag"; repo: string; name: string; commit: string }
  | { action: "cherry-pick"; repo: string; branch: string; commit: string; expectedHead: string | null; message?: string }
  | { action: "revert"; repo: string; branch: string; commit: string; expectedHead: string | null; message?: string }
  | { action: "merge"; repo: string; source: string; target: string; expectedHead: string | null; message?: string; resolutions?: Record<string, MergeResolution> }
  | { action: "members" }
  | { action: "set-member"; member: string; memberRole: RepositoryRole | null }
  | { action: "audit"; after?: number; limit?: number }
  | { action: "remove"; repo: string; path: string; expectedHead: string; message?: string; branch?: string }
  | { action: "restore"; repo: string; commit: string; path: string; expectedHead: string | null; message?: string; branch?: string }
  | { action: "rename"; repo: string; from: string; to: string; expectedHead: string | null; message?: string; branch?: string }
  | { action: "list" }
  | { action: "create"; name: string }
  | { action: "rename-repository"; repo: string; name: string }
  | { action: "set-repository-visibility"; repo: string; visibility: "private" | "internal" | "public" }
  | { action: "delete-repository"; repo: string; name: string }
  | { action: "save"; repo: string; path: string; content: string; encoding?: "utf-8" | "base64"; expectedHead: string | null; message?: string; branch?: string }
  | { action: "load"; repo: string; commit: string; path: string; encoding?: "utf-8" | "base64" }
  | { action: "history"; repo: string; branch?: string; limit?: number; before?: string }
  | { action: "compare"; repo: string; base: string; head: string }
  | { action: "file-history"; repo: string; branch: string; path: string; limit?: number }
  | { action: "blame"; repo: string; commit: string; path: string }
  | { action: "archive"; repo: string; commit: string; folder: string }
  | { action: "search"; repo: string; commit: string; query: string; limit?: number }
  | { action: "diff"; repo: string; from: string | null; to: string; patch?: boolean }
  | { action: "fork"; repo: string; name: string }
  | { action: "star"; repo: string; starred: boolean }
  | { action: "watch"; repo: string; watching: boolean }
  | { action: "open-pull"; repo: string; title: string; body?: string; base: string; head: string; draft?: boolean }
  | { action: "pulls"; repo: string; state?: PullRequestState }
  | { action: "pull"; repo: string; number: number }
  | { action: "review-pull"; repo: string; number: number; state: ReviewState; body?: string }
  | { action: "ready-pull" | "close-pull"; repo: string; number: number }
  | { action: "merge-pull"; repo: string; number: number; method?: MergeMethod; expectedHead: string | null; message?: string }
  | { action: "pull-codeowners"; repo: string; number: number }
  | { action: "comment-pull"; repo: string; number: number; path: string; line: number; body: string }
  | { action: "reply-pull-comment"; repo: string; number: number; comment: number; body: string }
  | { action: "resolve-pull-comment"; repo: string; number: number; comment: number; resolved: boolean }
  | { action: "open-issue"; repo: string; title: string; body?: string }
  | { action: "issues"; repo: string; state?: IssueState }
  | { action: "issue" | "reopen-issue"; repo: string; number: number }
  | { action: "comment-issue"; repo: string; number: number; body: string }
  | { action: "edit-issue"; repo: string; number: number; title?: string; body?: string }
  | { action: "close-issue"; repo: string; number: number; reason?: CloseReason }
  | { action: "labels" | "milestones"; repo: string }
  | { action: "create-label"; repo: string; name: string; color?: string; description?: string }
  | { action: "delete-label"; repo: string; name: string }
  | { action: "issue-labels" | "issue-assignees"; repo: string; number: number; labels?: string[]; assignees?: string[] }
  | { action: "create-milestone"; repo: string; title: string; description?: string; dueOn?: string }
  | { action: "issue-milestone"; repo: string; number: number; milestone: string | null }
  | { action: "wiki-pages"; repo: string }
  | { action: "wiki-page" | "delete-wiki-page"; repo: string; slug: string }
  | { action: "save-wiki-page"; repo: string; slug?: string; title: string; body?: string; expectedRevision?: number }
  | { action: "provision" }
  | { action: "token" }
  | { action: "consent"; scopes: ("repo:read" | "repo:write" | "repo:admin")[] };
export interface LabyrinthClientOptions {
  endpoint: string;
  /** Return a real opaque CID session token; never a product API key or an unverified CID. */
  token?: () => string | undefined | Promise<string | undefined>;
  fetch?: typeof fetch;
}
export function secureLabyrinthEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new Error("Labyrinth requires HTTPS (loopback HTTP only for development)");
  return url.href;
}
/**
 * Picks the hosted Labyrinth for a visitor's country. `spec` is either one URL, or a map such as
 * "RU=https://lbrnth.cumuluscloud.app/api/labyrinth,*=https://lbrnth-us.cumuluscloud.app/api/labyrinth"
 * (Russia on the Russia server, everyone else on the US one). `country` is Cloudflare's
 * cf-ipcountry value. A map with no matching entry and no "*" yields undefined (not configured).
 */
export function labyrinthEndpointFor(spec: string, country: string | null | undefined): string | undefined {
  if (!spec.includes("=")) return spec;
  const routes = new Map<string, string>();
  for (const part of spec.split(",")) {
    const i = part.indexOf("=");
    if (i < 1) throw new Error("Invalid Labyrinth endpoint map");
    const code = part.slice(0, i).trim().toUpperCase();
    if (!(code === "*" || /^[A-Z]{2}$/.test(code))) throw new Error("Invalid Labyrinth endpoint map");
    routes.set(code, part.slice(i + 1).trim());
  }
  const cc = (country ?? "").trim().toUpperCase();
  return (/^[A-Z]{2}$/.test(cc) ? routes.get(cc) : undefined) ?? routes.get("*");
}
export function createLabyrinthClient(product: string, options: LabyrinthClientOptions) {
  const endpoint = secureLabyrinthEndpoint(options.endpoint);
  const send = async <T>(command: LabyrinthCommand): Promise<T> => {
    const token = await options.token?.();
    const headers: Record<string, string> = { "content-type": "application/json", "x-labyrinth": "1" };
    if (token) {
      if (!/^[^\s]{1,512}$/.test(token)) throw new Error("Invalid CID session token");
      headers.authorization = `Bearer ${token}`;
    }
    const response = await (options.fetch ?? fetch)(endpoint, { method: "POST", headers, body: JSON.stringify({ ...command, product }), credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Labyrinth request denied (${response.status})`);
    return await response.json() as T;
  };
  return {
    product,
    commit: (repo: string, changes: ArtifactChanges, expectedHead: string | null, message: string, branch?: string) => send<ArtifactCommit>({ action: "commit", repo, changes, expectedHead, message, branch }),
    saveArtifact: (repo: string, path: string, artifact: EncodedArtifact, expectedHead: string | null, message?: string, branch?: string) => send<ArtifactCommit>({ action: "save", repo, path, ...artifact, expectedHead, message, branch }),
    loadArtifact: (repo: string, commit: string, path: string) => send<EncodedArtifact>({ action: "load", repo, commit, path, encoding: "base64" }),
    createOrganization: (name: string) => send<{ id: string; name: string }>({ action: "organization", name }),
    session: () => send<RepositorySession>({ action: "session" }),
    createBranch: (repo: string, name: string, from: string | null) => send<void>({ action: "branch", repo, name, from }),
    /** Administrators: a protected branch refuses direct commits and deletion; it changes by merge only. */
    protectBranch: (repo: string, name: string, protect: boolean) => send<void>({ action: "protect-branch", repo, name, protect }),
    /** Delete a branch (never `main`) when its head is still `expectedHead`; commits and tags are kept. */
    renameBranch: (repo: string, name: string, to: string, expectedHead: string | null) => send<void>({ action: "rename-branch", repo, name, to, expectedHead }),
    deleteBranch: (repo: string, name: string, expectedHead: string | null) => send<void>({ action: "delete-branch", repo, name, expectedHead }),
    createTag: (repo: string, name: string, commit: string) => send<void>({ action: "tag", repo, name, commit }),
    /** Merge branch `source` into `target`; a "conflict" result lists paths and writes nothing. */
    /** Undo one earlier non-merge commit on a branch with a new commit; conflicts are listed and nothing is written. */
    revert: (repo: string, branch: string, commit: string, expectedHead: string | null, message?: string) => send<RevertResult>({ action: "revert", repo, branch, commit, expectedHead, message }),
    cherryPick: (repo: string, branch: string, commit: string, expectedHead: string | null, message?: string) => send<CherryPickResult>({ action: "cherry-pick", repo, branch, commit, expectedHead, message }),
    merge: (repo: string, source: string, target: string, expectedHead: string | null, message?: string, resolutions?: Record<string, MergeResolution>) => send<MergeResult>({ action: "merge", repo, source, target, expectedHead, message, resolutions }),
    members: () => send<RepositoryMember[]>({ action: "members" }),
    setMember: (member: string, memberRole: RepositoryRole | null) => send<void>({ action: "set-member", member, memberRole }),
    audit: (after?: number, limit?: number) => send<RepositoryAuditEntry[]>({ action: "audit", after, limit }),
    remove: (repo: string, path: string, expectedHead: string, message?: string, branch?: string) => send<ArtifactCommit>({ action: "remove", repo, path, expectedHead, message, branch }),
    /** Move one artifact, or every artifact under a folder, to a new path in one commit. Refused if the destination exists. */
    restore: (repo: string, commit: string, path: string, expectedHead: string | null, message?: string, branch?: string) => send<{ commit: ArtifactCommit; restored: number; removed: number }>({ action: "restore", repo, commit, path, expectedHead, message, branch }),
    rename: (repo: string, from: string, to: string, expectedHead: string | null, message?: string, branch?: string) => send<{ commit: ArtifactCommit; moved: number }>({ action: "rename", repo, from, to, expectedHead, message, branch }),
    repositories: () => send<RepositoryInfo[]>({ action: "list" }),
    createRepository: (name: string) => send<RepositoryInfo>({ action: "create", name }),
    /** Administrators: rename a repository (the new name must be free). */
    renameRepository: (repo: string, name: string) => send<RepositoryInfo>({ action: "rename-repository", repo, name }),
    /** Administrators: set a repository to private, internal or public. Every change is audited. */
    setRepositoryVisibility: (repo: string, visibility: "private" | "internal" | "public") => send<RepositoryInfo>({ action: "set-repository-visibility", repo, visibility }),
    /** Administrators: permanently delete a repository; `confirmName` must be its current name. */
    deleteRepository: (repo: string, confirmName: string) => send<void>({ action: "delete-repository", repo, name: confirmName }),
    save: (repo: string, path: string, content: string, expectedHead: string | null, message?: string, branch?: string) => send<ArtifactCommit>({ action: "save", repo, path, content, expectedHead, message, branch }),
    load: async (repo: string, commit: string, path: string) => (await send<{ content: string }>({ action: "load", repo, commit, path })).content,
    history: (repo: string, branch?: string, limit?: number, before?: string) => send<ArtifactCommit[]>({ action: "history", repo, branch, limit, before }),
    /** With `patch`, text files carry a unified line patch (null for binary or oversized files). */
    diff: (repo: string, from: string | null, to: string, patch?: boolean) => send<{ path: string; before: string | null; after: string | null; kind: string; patch?: string | null }[]>({ action: "diff", repo, from, to, patch }),
    /** Versions on a branch (newest first) where one path was added, changed or deleted (limit 1-200). */
    compare: (repo: string, base: string, head: string) => send<CompareResult>({ action: "compare", repo, base, head }),
    fileHistory: (repo: string, branch: string, path: string, limit?: number) => send<{ commits: ArtifactCommit[]; truncated: boolean }>({ action: "file-history", repo, branch, path, limit }),
    /** Which version introduced each line of a text file in one version (first-parent history). `lines[i].commit` indexes `commits`. */
    blame: (repo: string, commit: string, path: string) => send<{ commits: ArtifactCommit[]; lines: { commit: number; text: string }[] }>({ action: "blame", repo, commit, path }),
    /** Every file under `folder` (for example `products/<product>`) in one version as an uncompressed ZIP, base64-encoded (max 5000 files, 16 MiB). */
    archive: (repo: string, commit: string, folder: string) => send<{ files: number; bytes: number; content: string; encoding: "base64" }>({ action: "archive", repo, commit, folder }),
    /** Case-insensitive literal text search over the text files of one version (max 200 matches). */
    search: (repo: string, commit: string, query: string, limit?: number) => send<{ matches: { path: string; line: number; text: string }[]; truncated: boolean; skipped: number }>({ action: "search", repo, commit, query, limit }),
    /** User-invoked consent only; requires direct CID login, not a repository token. */
    consent: (scopes: ("repo:read" | "repo:write" | "repo:admin")[]) => send<unknown>({ action: "consent", scopes }),
    /** Same-origin CID cookie only; keep the returned repository-only bearer in memory. */
    sessionToken: () => send<{ token: string; expiresAt: string }>({ action: "token" }),
    provision: () => send<{ id: string; name: string }>({ action: "provision" }),
    /** Copy a repository into the same organization (never across organizations). Stars, watches, PRs and issues are not copied. */
    fork: (repo: string, name: string) => send<RepositoryInfo>({ action: "fork", repo, name }),
    star: (repo: string, starred: boolean) => send<RepositoryInfo>({ action: "star", repo, starred }),
    watch: (repo: string, watching: boolean) => send<RepositoryInfo>({ action: "watch", repo, watching }),
    openPullRequest: (repo: string, input: { title: string; body?: string; base: string; head: string; draft?: boolean }) => send<PullRequest>({ action: "open-pull", repo, ...input }),
    pullRequests: (repo: string, state?: PullRequestState) => send<PullRequest[]>({ action: "pulls", repo, state }),
    pullRequest: (repo: string, number: number) => send<PullRequest>({ action: "pull", repo, number }),
    reviewPullRequest: (repo: string, number: number, input: { state: ReviewState; body?: string }) => send<PullRequest>({ action: "review-pull", repo, number, ...input }),
    readyPullRequest: (repo: string, number: number) => send<PullRequest>({ action: "ready-pull", repo, number }),
    closePullRequest: (repo: string, number: number) => send<PullRequest>({ action: "close-pull", repo, number }),
    /** CODEOWNERS report for a pull request: the owners file, changed paths and owned paths still missing an approval. */
    /** Inline review comment on one line of a file at the pull request head. */
    commentOnPullRequest: (repo: string, number: number, input: { path: string; line: number; body: string }) => send<PullRequest>({ action: "comment-pull", repo, number, ...input }),
    resolvePullComment: (repo: string, number: number, comment: number, resolved: boolean) => send<PullRequest>({ action: "resolve-pull-comment", repo, number, comment, resolved }),
    /** Reply in the thread of an inline comment. */
    replyToPullComment: (repo: string, number: number, comment: number, body: string) => send<PullRequest>({ action: "reply-pull-comment", repo, number, comment, body }),
    pullRequestCodeOwners: (repo: string, number: number) => send<{ file: string | null; changed: string[]; gaps: CodeOwnerGap[] }>({ action: "pull-codeowners", repo, number }),
    /** `expectedHead` is the target branch head the caller saw; a moved branch refuses the merge. */
    mergePullRequest: (repo: string, number: number, input: { expectedHead: string | null; method?: MergeMethod; message?: string }) => send<PullRequest>({ action: "merge-pull", repo, number, ...input }),
    openIssue: (repo: string, input: { title: string; body?: string }) => send<Issue>({ action: "open-issue", repo, ...input }),
    issues: (repo: string, state?: IssueState) => send<Issue[]>({ action: "issues", repo, state }),
    issue: (repo: string, number: number) => send<Issue>({ action: "issue", repo, number }),
    commentIssue: (repo: string, number: number, body: string) => send<Issue>({ action: "comment-issue", repo, number, body }),
    editIssue: (repo: string, number: number, input: { title?: string; body?: string }) => send<Issue>({ action: "edit-issue", repo, number, ...input }),
    closeIssue: (repo: string, number: number, reason?: CloseReason) => send<Issue>({ action: "close-issue", repo, number, reason }),
    reopenIssue: (repo: string, number: number) => send<Issue>({ action: "reopen-issue", repo, number }),
    labels: (repo: string) => send<IssueLabel[]>({ action: "labels", repo }),
    createLabel: (repo: string, input: { name: string; color?: string; description?: string }) => send<IssueLabel>({ action: "create-label", repo, ...input }),
    deleteLabel: (repo: string, name: string) => send<void>({ action: "delete-label", repo, name }),
    /** Replaces the whole label set of an issue; every name must already exist in the repository. */
    setIssueLabels: (repo: string, number: number, labels: string[]) => send<Issue>({ action: "issue-labels", repo, number, labels }),
    setIssueAssignees: (repo: string, number: number, assignees: string[]) => send<Issue>({ action: "issue-assignees", repo, number, assignees }),
    milestones: (repo: string) => send<IssueMilestone[]>({ action: "milestones", repo }),
    createMilestone: (repo: string, input: { title: string; description?: string; dueOn?: string }) => send<IssueMilestone>({ action: "create-milestone", repo, ...input }),
    setIssueMilestone: (repo: string, number: number, milestone: string | null) => send<Issue>({ action: "issue-milestone", repo, number, milestone }),
    /** Wiki pages by title, without bodies or history. */
    wikiPages: (repo: string) => send<WikiPageSummary[]>({ action: "wiki-pages", repo }),
    wikiPage: (repo: string, slug: string) => send<WikiPage>({ action: "wiki-page", repo, slug }),
    /** Creates a page, or edits it when `slug` exists. Pass `expectedRevision` to refuse a save over someone else's change. */
    saveWikiPage: (repo: string, input: { slug?: string; title: string; body?: string; expectedRevision?: number }) => send<WikiPage>({ action: "save-wiki-page", repo, ...input }),
    deleteWikiPage: (repo: string, slug: string) => send<void>({ action: "delete-wiki-page", repo, slug }),
  };
}
