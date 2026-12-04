import { createHash, randomBytes } from "node:crypto";
import { Labyrinth } from "./service.ts";
import { LabyrinthError } from "./model.ts";
import type { GitService } from "./git-protocol.ts";
import type { CherryPickInput, CommitInput, LabyrinthOptions, MergeInput, RenameInput, RestoreInput, RevertInput, Role, Scope, LabyrinthStorage } from "./model.ts";
import { labyrinthProduct } from "@infinitum/lbrnth-client";

export interface CidLabyrinthOptions extends Pick<LabyrinthOptions, "entitled" | "clock" | "limits"> {
  /** Explicit storage is mandatory; MemoryStorage must be deliberately selected for tests. */
  storage: LabyrinthStorage;
  /**
   * A Labyrinth the host already built over `storage` (LabyrinthHost shares one across
   * requests). Its can/canProvision callbacks must consult the same CID authority.
   */
  labyrinth?: Labyrinth;
  /** Where repository-only bearer grants live. Defaults to process memory. */
  delegations?: DelegationStore;
}

/**
 * The Cumulus://ID operations Labyrinth relies on. CidService satisfies it directly;
 * LabyrinthHost supplies a per-request view of a remote, authoritative CID directory.
 */
export interface CidAuthority {
  authenticate(token: string): { account: { cid: string }; session: { id: string } } | null;
  isSessionActive(cid: string, sessionId: string): boolean;
  organizationMembership(cid: string): { id: string; name: string; admin: boolean } | null;
  can(cid: string, app: string, scope: string): boolean;
  permissions(cid: string): { app: string; scopes: string[] }[];
  createOrganization(name: string, adminCid: string): Promise<{ id: string; name: string }>;
  grant(cid: string, app: string, scopes: string[]): Promise<unknown>;
}

/** A repository-only bearer grant. Only the SHA-256 of the bearer is ever a key. */
export interface DelegationGrant { cid: string; orgId: string; parentSession: string; expires: number }
export interface DelegationStore {
  get(tokenHash: string): DelegationGrant | undefined;
  set(tokenHash: string, grant: DelegationGrant): void;
  delete(tokenHash: string): void;
  entries(): Iterable<[string, DelegationGrant]>;
  readonly size: number;
}

/** Cumulus://ID is the authority: raw CID/org strings are never credentials. */
export class CidLabyrinth {
  readonly #cid: CidAuthority;
  readonly #lab: Labyrinth;
  readonly #clock: () => Date;
  readonly #grants: DelegationStore;
  #tokenHash(token: string) { return createHash("sha256").update(token).digest("hex"); }
  constructor(cid: CidAuthority, options: CidLabyrinthOptions) {
    if (!options.storage) throw new LabyrinthError("invalid", "Explicit Labyrinth storage is required");
    this.#cid = cid;
    this.#clock = options.clock ?? (() => new Date());
    this.#grants = options.delegations ?? new Map();
    this.#lab = options.labyrinth ?? new Labyrinth({ ...options, can: cid.can.bind(cid), canProvision: (actor, orgId) => {
      const membership = cid.organizationMembership(actor);
      return membership?.id === orgId && membership.admin;
    } });
  }
  #identity(token: string) {
    if (typeof token !== "string" || !token || token.length > 512) throw new LabyrinthError("forbidden", "Cumulus ID sign-in required");
    const auth = this.#cid.authenticate(token);
    const delegated = token.startsWith("lbrnth_") ? this.#grants.get(this.#tokenHash(token)) : undefined;
    const validDelegation = delegated && delegated.expires > this.#clock().getTime() && this.#cid.isSessionActive(delegated.cid, delegated.parentSession);
    const actor = auth?.account.cid ?? (validDelegation ? delegated.cid : undefined);
    if (!actor) throw new LabyrinthError("forbidden", "Cumulus ID session expired or revoked");
    const org = this.#cid.organizationMembership(actor);
    if (!org || (delegated && org.id !== delegated.orgId)) throw new LabyrinthError("forbidden", "Client organization membership required");
    return { cid: actor, org, parentSession: auth?.session.id ?? delegated!.parentSession, delegated: !auth };
  }
  session(token: string) {
    const direct = this.#cid.authenticate(token);
    const identity = direct ? { cid: direct.account.cid, org: this.#cid.organizationMembership(direct.account.cid), delegated: false } : this.#identity(token);
    return { cid: identity.cid, organization: identity.org ? { id: identity.org.id, name: identity.org.name, admin: identity.org.admin } : null, delegated: identity.delegated,
      scopes: (["repo:read", "repo:write", "repo:admin"] as Scope[]).filter(scope => this.#cid.can(identity.cid, "LBRNTH", scope)) };
  }
  async createOrganization(token: string, name: string) {
    const direct = this.#cid.authenticate(token);
    if (!direct) throw new LabyrinthError("forbidden", "Direct Cumulus ID sign-in required");
    if (this.#cid.organizationMembership(direct.account.cid)) throw new LabyrinthError("conflict", "Account already belongs to an organization");
    if (typeof name !== "string" || !name.trim() || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) throw new LabyrinthError("invalid", "Organization name required");
    const org = await this.#cid.createOrganization(name.trim(), direct.account.cid);
    return { id: org.id, name: org.name };
  }
  /** Exchange an authenticated browser CID cookie for a short-lived, repository-only bearer.
   * This credential is NOT a CID login token and cannot authenticate to other CID products. */
  issueToken(token: string): { token: string; expiresAt: string } {
    const identity = this.#identity(token);
    if (identity.delegated) throw new LabyrinthError("forbidden", "A direct Cumulus ID session is required to issue credentials");
    this.#lab.recordCredentialIssue(identity.cid, identity.org.id); // live plan, membership, read consent, no credential bytes in audit
    const now = this.#clock().getTime();
    for (const [hash, grant] of [...this.#grants.entries()]) if (grant.expires <= now || !this.#cid.isSessionActive(grant.cid, grant.parentSession)) this.#grants.delete(hash);
    if (this.#grants.size >= 1000 || [...this.#grants.entries()].filter(([, g]) => g.parentSession === identity.parentSession).length >= 8) throw new LabyrinthError("capacity", "Repository credential capacity exceeded");
    const bearer = `lbrnth_${randomBytes(32).toString("base64url")}`;
    const expires = now + 15 * 60000;
    this.#grants.set(this.#tokenHash(bearer), { cid: identity.cid, orgId: identity.org.id, parentSession: identity.parentSession, expires });
    return { token: bearer, expiresAt: new Date(expires).toISOString() };
  }
  /** Explicit user consent, recorded by CID/Firmament; never grants a paid plan or a team role. */
  async consent(token: string, scopes: Scope[]) {
    const identity = this.#identity(token);
    if (identity.delegated) throw new LabyrinthError("forbidden", "Direct Cumulus ID sign-in required for consent");
    if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > 3 || scopes.some(scope => !["repo:read", "repo:write", "repo:admin"].includes(scope))) throw new LabyrinthError("invalid", "Invalid Labyrinth consent scopes");
    // Idempotent repeat consent must not become an unbounded ledger-append endpoint.
    if (scopes.every(scope => this.#cid.can(identity.cid, "LBRNTH", scope))) return this.#cid.permissions(identity.cid).find(grant => grant.app === "LBRNTH")!;
    return this.#cid.grant(identity.cid, "LBRNTH", scopes);
  }
  provision(token: string) {
    const { cid, org } = this.#identity(token);
    return this.#lab.createOrganization(cid, org.id, org.name);
  }
  /** Retained handles reauthenticate on EVERY call, including directory and session revocation. */
  forSession(token: string) {
    this.#identity(token);
    const call = <T>(fn: (cid: string, orgId: string) => T): T => {
      const { cid, org } = this.#identity(token);
      return fn(cid, org.id);
    };
    const adminCall = <T>(fn: (cid: string, orgId: string) => T): T => {
      const { cid, org } = this.#identity(token);
      if (!org.admin) throw new LabyrinthError("forbidden", "Current CID organization admin required");
      return fn(cid, org.id);
    };
    return {
      repositories: () => call((cid, org) => this.#lab.repositories(cid, org)),
      /** The token's organization must equal `expectedOrg` from the URL; otherwise forbidden. */
      gitRefs: (repo: string, service: GitService, expectedOrg: string) => call((cid, org) => {
        if (org !== expectedOrg) throw new LabyrinthError("forbidden", "Repository is not in this Cumulus ID organization");
        return this.#lab.gitRefs(cid, org, repo, service);
      }),
      createRepository: (name: string) => call((cid, org) => this.#lab.createRepository(cid, org, name)),
      renameRepository: (repo: string, name: string) => call((cid, org) => this.#lab.renameRepository(cid, org, repo, name)),
      setRepositoryVisibility: (repo: string, visibility: string) => call((cid, org) => this.#lab.setRepositoryVisibility(cid, org, repo, visibility)),
      deleteRepository: (repo: string, confirmName: string) => call((cid, org) => this.#lab.deleteRepository(cid, org, repo, confirmName)),
      commit: (repo: string, input: CommitInput) => call((cid, org) => this.#lab.commit(cid, org, repo, input)),
      readFile: (repo: string, commit: string, path: string) => call((cid, org) => this.#lab.readFile(cid, org, repo, commit, path)),
      history: (repo: string, branch?: string, limit?: number, before?: string) => call((cid, org) => this.#lab.history(cid, org, repo, branch, limit, before)),
      diff: (repo: string, from: string | null, to: string, options?: { patch?: boolean }) => call((cid, org) => this.#lab.diff(cid, org, repo, from, to, options)),
      search: (repo: string, commit: string, query: string, limit?: number) => call((cid, org) => this.#lab.search(cid, org, repo, commit, query, limit)),
      createBranch: (repo: string, name: string, from: string | null) => call((cid, org) => this.#lab.createBranch(cid, org, repo, name, from)),
      setBranchProtection: (repo: string, name: string, protect: boolean) => call((cid, org) => this.#lab.setBranchProtection(cid, org, repo, name, protect)),
      deleteBranch: (repo: string, name: string, expectedHead: string | null) => call((cid, org) => this.#lab.deleteBranch(cid, org, repo, name, expectedHead)),
      renameBranch: (repo: string, from: string, to: string, expectedHead: string | null) => call((cid, org) => this.#lab.renameBranch(cid, org, repo, from, to, expectedHead)),
      createTag: (repo: string, name: string, commit: string) => call((cid, org) => this.#lab.createTag(cid, org, repo, name, commit)),
      merge: (repo: string, input: MergeInput) => call((cid, org) => this.#lab.merge(cid, org, repo, input)),
      revert: (repo: string, input: RevertInput) => call((cid, org) => this.#lab.revert(cid, org, repo, input)),
      cherryPick: (repo: string, input: CherryPickInput) => call((cid, org) => this.#lab.cherryPick(cid, org, repo, input)),
      compare: (repo: string, base: string, head: string) => call((cid, org) => this.#lab.compare(cid, org, repo, base, head)),
      fileHistory: (repo: string, branch: string, path: string, limit?: number) => call((cid, org) => this.#lab.fileHistory(cid, org, repo, branch, path, limit)),
      rename: (repo: string, input: RenameInput) => call((cid, org) => this.#lab.rename(cid, org, repo, input)),
      restore: (repo: string, input: RestoreInput) => call((cid, org) => this.#lab.restore(cid, org, repo, input)),
      blame: (repo: string, commit: string, path: string) => call((cid, org) => this.#lab.blame(cid, org, repo, commit, path)),
      archive: (repo: string, commit: string, folder: string) => call((cid, org) => this.#lab.archive(cid, org, repo, commit, folder)),
      fork: (repo: string, name: string) => call((cid, org) => this.#lab.forkRepository(cid, org, repo, name)),
      setStar: (repo: string, starred: boolean) => call((cid, org) => this.#lab.setStar(cid, org, repo, starred)),
      setWatch: (repo: string, watching: boolean) => call((cid, org) => this.#lab.setWatch(cid, org, repo, watching)),
      openPullRequest: (repo: string, input: Parameters<Labyrinth["openPullRequest"]>[3]) => call((cid, org) => this.#lab.openPullRequest(cid, org, repo, input)),
      pullRequests: (repo: string, state?: Parameters<Labyrinth["pullRequests"]>[3]) => call((cid, org) => this.#lab.pullRequests(cid, org, repo, state)),
      pullRequest: (repo: string, number: number) => call((cid, org) => this.#lab.pullRequest(cid, org, repo, number)),
      pullCodeOwners: (repo: string, number: number) => call((cid, org) => this.#lab.pullCodeOwners(cid, org, repo, number)),
      commentOnPullRequest: (repo: string, number: number, input: Parameters<Labyrinth["commentOnPullRequest"]>[4]) => call((cid, org) => this.#lab.commentOnPullRequest(cid, org, repo, number, input)),
      resolvePullComment: (repo: string, number: number, comment: number, resolved: boolean) => call((cid, org) => this.#lab.resolvePullComment(cid, org, repo, number, comment, resolved)),
      replyToPullComment: (repo: string, number: number, comment: number, body: string) => call((cid, org) => this.#lab.replyToPullComment(cid, org, repo, number, comment, body)),
      reviewPullRequest: (repo: string, number: number, input: Parameters<Labyrinth["reviewPullRequest"]>[4]) => call((cid, org) => this.#lab.reviewPullRequest(cid, org, repo, number, input)),
      readyPullRequest: (repo: string, number: number) => call((cid, org) => this.#lab.readyPullRequest(cid, org, repo, number)),
      closePullRequest: (repo: string, number: number) => call((cid, org) => this.#lab.closePullRequest(cid, org, repo, number)),
      mergePullRequest: (repo: string, number: number, input: Parameters<Labyrinth["mergePullRequest"]>[4]) => call((cid, org) => this.#lab.mergePullRequest(cid, org, repo, number, input)),
      openIssue: (repo: string, input: Parameters<Labyrinth["openIssue"]>[3]) => call((cid, org) => this.#lab.openIssue(cid, org, repo, input)),
      issues: (repo: string, state?: Parameters<Labyrinth["issues"]>[3]) => call((cid, org) => this.#lab.issues(cid, org, repo, state)),
      issue: (repo: string, number: number) => call((cid, org) => this.#lab.issue(cid, org, repo, number)),
      commentIssue: (repo: string, number: number, body: string) => call((cid, org) => this.#lab.commentIssue(cid, org, repo, number, body)),
      editIssue: (repo: string, number: number, input: Parameters<Labyrinth["editIssue"]>[4]) => call((cid, org) => this.#lab.editIssue(cid, org, repo, number, input)),
      closeIssue: (repo: string, number: number, reason?: Parameters<Labyrinth["closeIssue"]>[4]) => call((cid, org) => this.#lab.closeIssue(cid, org, repo, number, reason)),
      reopenIssue: (repo: string, number: number) => call((cid, org) => this.#lab.reopenIssue(cid, org, repo, number)),
      labels: (repo: string) => call((cid, org) => this.#lab.labels(cid, org, repo)),
      createLabel: (repo: string, input: Parameters<Labyrinth["createLabel"]>[3]) => call((cid, org) => this.#lab.createLabel(cid, org, repo, input)),
      deleteLabel: (repo: string, name: string) => call((cid, org) => this.#lab.deleteLabel(cid, org, repo, name)),
      setIssueLabels: (repo: string, number: number, labels: string[]) => call((cid, org) => this.#lab.setIssueLabels(cid, org, repo, number, labels)),
      setIssueAssignees: (repo: string, number: number, assignees: string[]) => call((cid, org) => this.#lab.setIssueAssignees(cid, org, repo, number, assignees)),
      milestones: (repo: string) => call((cid, org) => this.#lab.milestones(cid, org, repo)),
      createMilestone: (repo: string, input: Parameters<Labyrinth["createMilestone"]>[3]) => call((cid, org) => this.#lab.createMilestone(cid, org, repo, input)),
      setIssueMilestone: (repo: string, number: number, milestone: string | null) => call((cid, org) => this.#lab.setIssueMilestone(cid, org, repo, number, milestone)),
      wikiPages: (repo: string) => call((cid, org) => this.#lab.wikiPages(cid, org, repo)),
      wikiPage: (repo: string, slug: string) => call((cid, org) => this.#lab.wikiPage(cid, org, repo, slug)),
      saveWikiPage: (repo: string, input: Parameters<Labyrinth["saveWikiPage"]>[3]) => call((cid, org) => this.#lab.saveWikiPage(cid, org, repo, input)),
      deleteWikiPage: (repo: string, slug: string) => call((cid, org) => this.#lab.deleteWikiPage(cid, org, repo, slug)),
      members: () => call((cid, org) => this.#lab.members(cid, org)),
      setMember: (member: string, role: Role | null) => adminCall((cid, org) => {
        // Labyrinth role is explicit, but the target must still belong to the same CID directory org.
        const target = role !== null ? this.#cid.organizationMembership(member) : null;
        if (role !== null && target?.id !== org) throw new LabyrinthError("forbidden", "Target is not a member of this client organization");
        if ((role === "owner" || role === "admin") && !target?.admin) throw new LabyrinthError("forbidden", "Administrative Labyrinth roles require a current CID org admin");
        return this.#lab.setMember(cid, org, member, role);
      }),
      audit: (after?: number, limit?: number) => adminCall((cid, org) => this.#lab.audit(cid, org, after, limit)),
    };
  }
  forProduct(token: string, product: string) {
    let id;
    try { id = labyrinthProduct(product); } catch { throw new LabyrinthError("invalid", "Unknown Labyrinth product"); }
    const session = this.forSession(token);
    const pathFor = (path: string) => {
      if (typeof path !== "string" || !path) throw new LabyrinthError("invalid", "Artifact path required");
      return `products/${id}/${path}`;
    };
    return {
      product: id,
      repositories: session.repositories, createRepository: session.createRepository,
      save: (repo: string, path: string, content: string | Uint8Array, expectedHead: string | null, message = `Save ${id} artifact`, branch = "main") => session.commit(repo, { branch, expectedHead, message, changes: { [pathFor(path)]: content } }),
      commit: (repo: string, input: CommitInput) => {
        if (!input || !input.changes || typeof input.changes !== "object" || Array.isArray(input.changes)) throw new LabyrinthError("invalid", "Artifact changes required");
        const changes: CommitInput["changes"] = Object.create(null);
        if (Object.keys(input.changes).length > 1000) throw new LabyrinthError("invalid", "Too many artifact changes");
        for (const [path, content] of Object.entries(input.changes)) changes[pathFor(path)] = content;
        return session.commit(repo, { ...input, changes });
      },
      remove: (repo: string, path: string, expectedHead: string, message = `Remove ${id} artifact`, branch = "main") => session.commit(repo, { branch, expectedHead, message, changes: { [pathFor(path)]: null } }),
      rename: (repo: string, from: string, to: string, expectedHead: string | null, message?: string, branch = "main") => session.rename(repo, { branch, from: pathFor(from), to: pathFor(to), expectedHead, message }),
      restore: (repo: string, commit: string, path: string, expectedHead: string | null, message?: string, branch = "main") => session.restore(repo, { branch, commit, path: pathFor(path), expectedHead, message }),
      load: (repo: string, commit: string, path: string) => session.readFile(repo, commit, pathFor(path)),
      history: session.history, diff: session.diff,
    };
  }
}
