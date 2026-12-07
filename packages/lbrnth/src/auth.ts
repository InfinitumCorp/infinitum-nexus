import { createHash, randomBytes } from "node:crypto";
import { Labyrinth } from "./service.ts";
import { LabyrinthError } from "./model.ts";
import type { CommitInput, LabyrinthOptions, Role, Scope, LabyrinthStorage } from "./model.ts";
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

/**
 * A mirror grant's parentSession. Mirror credentials (GitHub -> Labyrinth, RULES §11) are the one
 * bearer not bound to a live CID session: they stay valid while their issuer is still a member of
 * the organization, for at most MIRROR_DAYS, and can only list, create, branch, read history and commit.
 */
export const MIRROR_SESSION = "mirror:";
export const MIRROR_DAYS = 90;
export const MIRROR_ACTIONS: ReadonlySet<string> = new Set(["session", "list", "create", "branch", "history", "commit"]);
const MIRROR_LABEL = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const isMirrorGrant = (g: { parentSession: string }) => g.parentSession.startsWith(MIRROR_SESSION);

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
    const mirror = !!delegated && isMirrorGrant(delegated);
    // A mirror grant has no parent session: it lives while its issuer is a member of the same org (checked below).
    const validDelegation = delegated && delegated.expires > this.#clock().getTime() && (mirror || this.#cid.isSessionActive(delegated.cid, delegated.parentSession));
    const actor = auth?.account.cid ?? (validDelegation ? delegated.cid : undefined);
    if (!actor) throw new LabyrinthError("forbidden", "Cumulus ID session expired or revoked");
    const org = this.#cid.organizationMembership(actor);
    if (!org || (delegated && org.id !== delegated.orgId)) throw new LabyrinthError("forbidden", "Client organization membership required");
    return { cid: actor, org, parentSession: auth?.session.id ?? delegated!.parentSession, delegated: !auth, mirror: !auth && mirror };
  }
  session(token: string) {
    const direct = this.#cid.authenticate(token);
    const identity = direct ? { cid: direct.account.cid, org: this.#cid.organizationMembership(direct.account.cid), delegated: false } : this.#identity(token);
    return { cid: identity.cid, organization: identity.org ? { id: identity.org.id, name: identity.org.name, admin: identity.org.admin } : null, delegated: identity.delegated,
      // Present only on mirror sessions, so every other session reply keeps its exact shape.
      ...("mirror" in identity && identity.mirror === true ? { mirror: true as const } : {}),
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
    for (const [hash, grant] of [...this.#grants.entries()]) if (grant.expires <= now || (!isMirrorGrant(grant) && !this.#cid.isSessionActive(grant.cid, grant.parentSession))) this.#grants.delete(hash);
    if (this.#grants.size >= 1000 || [...this.#grants.entries()].filter(([, g]) => g.parentSession === identity.parentSession).length >= 8) throw new LabyrinthError("capacity", "Repository credential capacity exceeded");
    const bearer = `lbrnth_${randomBytes(32).toString("base64url")}`;
    const expires = now + 15 * 60000;
    this.#grants.set(this.#tokenHash(bearer), { cid: identity.cid, orgId: identity.org.id, parentSession: identity.parentSession, expires });
    return { token: bearer, expiresAt: new Date(expires).toISOString() };
  }
  /**
   * A mirror credential for CI (GitHub -> Labyrinth). Direct sign-in of a current org admin with
   * repo:write only. Shown once; only its SHA-256 is stored. Lives MIRROR_DAYS, or until the issuer
   * leaves the organization or an admin revokes it. Issuing is recorded in the audit chain.
   */
  issueMirrorToken(token: string, label: string): { token: string; label: string; expiresAt: string } {
    const identity = this.#identity(token);
    if (identity.delegated) throw new LabyrinthError("forbidden", "A direct Cumulus ID session is required to issue credentials");
    if (!identity.org.admin) throw new LabyrinthError("forbidden", "Current CID organization admin required");
    if (!this.#cid.can(identity.cid, "LBRNTH", "repo:write")) throw new LabyrinthError("forbidden", "Labyrinth write consent required");
    if (typeof label !== "string" || !MIRROR_LABEL.test(label)) throw new LabyrinthError("invalid", "Mirror label: 1-40 lowercase letters, digits, '.', '_' or '-'");
    const now = this.#clock().getTime();
    const mirrors = [...this.#grants.entries()].filter(([, g]) => isMirrorGrant(g) && g.orgId === identity.org.id && g.expires > now);
    if (mirrors.length >= 20 || this.#grants.size >= 1000) throw new LabyrinthError("capacity", "Mirror credential capacity exceeded; revoke unused ones");
    this.#lab.recordCredentialIssue(identity.cid, identity.org.id);
    const bearer = `lbrnth_mirror_${randomBytes(32).toString("base64url")}`;
    const expires = now + MIRROR_DAYS * 86400000;
    this.#grants.set(this.#tokenHash(bearer), { cid: identity.cid, orgId: identity.org.id, parentSession: `${MIRROR_SESSION}${label}`, expires });
    return { token: bearer, label, expiresAt: new Date(expires).toISOString() };
  }
  /** Revoke the organization's mirror credentials (all of them, or those with one label). Org admins only. */
  revokeMirrorTokens(token: string, label?: string): { revoked: number } {
    const identity = this.#identity(token);
    if (identity.delegated) throw new LabyrinthError("forbidden", "A direct Cumulus ID session is required to revoke credentials");
    if (!identity.org.admin) throw new LabyrinthError("forbidden", "Current CID organization admin required");
    if (label !== undefined && (typeof label !== "string" || !MIRROR_LABEL.test(label))) throw new LabyrinthError("invalid", "Invalid mirror label");
    let revoked = 0;
    for (const [hash, g] of [...this.#grants.entries()]) {
      if (isMirrorGrant(g) && g.orgId === identity.org.id && (label === undefined || g.parentSession === `${MIRROR_SESSION}${label}`)) { this.#grants.delete(hash); revoked++; }
    }
    this.#lab.recordCredentialRevoke(identity.cid, identity.org.id);
    return { revoked };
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
      createRepository: (name: string) => call((cid, org) => this.#lab.createRepository(cid, org, name)),
      commit: (repo: string, input: CommitInput) => call((cid, org) => this.#lab.commit(cid, org, repo, input)),
      readFile: (repo: string, commit: string, path: string) => call((cid, org) => this.#lab.readFile(cid, org, repo, commit, path)),
      history: (repo: string, branch?: string, limit?: number, before?: string) => call((cid, org) => this.#lab.history(cid, org, repo, branch, limit, before)),
      diff: (repo: string, from: string | null, to: string) => call((cid, org) => this.#lab.diff(cid, org, repo, from, to)),
      createBranch: (repo: string, name: string, from: string | null) => call((cid, org) => this.#lab.createBranch(cid, org, repo, name, from)),
      createTag: (repo: string, name: string, commit: string) => call((cid, org) => this.#lab.createTag(cid, org, repo, name, commit)),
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
      load: (repo: string, commit: string, path: string) => session.readFile(repo, commit, pathFor(path)),
      history: session.history, diff: session.diff,
    };
  }
}
