import { labyrinthProduct } from "@infinitum/lbrnth-client";
import { CidLabyrinth } from "./auth.ts";
import type { CommitInput, MergeResolution, Role, Scope } from "./model.ts";
import { LabyrinthError } from "./model.ts";
import { gitService } from "./git-protocol.ts";
const invalid = (): never => { throw new LabyrinthError("invalid", "Invalid Labyrinth command"); };
const text = (v: unknown): string => typeof v === "string" && v.length > 0 && v.length <= 4000 ? v : invalid();
const content = (value: unknown, encoding: unknown): string | Uint8Array => {
  if (typeof value !== "string") return invalid();
  if (encoding === undefined || encoding === "utf-8") return value;
  if (encoding !== "base64") return invalid();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) return invalid();
  return bytes;
};
const head = (v: unknown): string | null => v === null ? null : text(v);
const resolutions = (value: unknown): Record<string, MergeResolution> | undefined => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const entries = Object.entries(value);
  if (entries.length > 1000) return invalid();
  const out: Record<string, MergeResolution> = Object.create(null);
  for (const [path, choice] of entries) {
    if (choice === null || typeof choice === "string") out[path] = choice;
    else if (choice && typeof choice === "object" && !Array.isArray(choice)) {
      const c = choice as Record<string, unknown>;
      if (Object.hasOwn(c, "take")) { if ((c.take !== "target" && c.take !== "source") || Object.keys(c).length !== 1) return invalid(); out[path] = { take: c.take }; }
      else out[path] = content(c.content, c.encoding);
    } else return invalid();
  }
  return out;
};
const flag = (v: unknown): boolean => typeof v === "boolean" ? v : invalid();
/** Optional text that may be empty (issue and pull bodies). Bounds are enforced by the service. */
const optionalText = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > 65536) return invalid();
  return v;
};
const positive = (v: unknown): number => typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : invalid();
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback?: T): T => {
  if (v === undefined && fallback !== undefined) return fallback;
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? v as T : invalid();
};
const pullState = (v: unknown) => v === undefined ? undefined : pick(v, ["open", "closed", "merged", "all"] as const);
const issueState = (v: unknown) => v === undefined ? undefined : pick(v, ["open", "closed", "all"] as const);
const reviewState = (v: unknown) => pick(v, ["approved", "changes_requested", "commented"] as const);
const pullMethod = (v: unknown) => pick(v, ["merge", "squash", "rebase"] as const, "merge");
const closeReason = (v: unknown) => pick(v, ["completed", "not_planned"] as const);
const stringList = (v: unknown): string[] => {
  if (!Array.isArray(v) || v.length > 100 || !v.every(item => typeof item === "string" && item.length > 0 && item.length <= 200)) return invalid();
  return v as string[];
};
export function labyrinthToken(header: string | null): string | undefined {
  return header?.match(/^Bearer ([^\s]{1,512})$/)?.[1];
}
/** No cid/org/role claims accepted. Server derives all authority from the live CID session. */
export function labyrinthCommand(auth: CidLabyrinth, token: string, value: unknown): unknown {
  auth.session(token); // authenticate before interpreting the request body
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const p = value as Record<string, unknown>;
  if (["cid", "org", "orgId", "role", "entitled"].some(k => Object.hasOwn(p, k))) return invalid();
  try { labyrinthProduct(text(p.product)); } catch { return invalid(); }
  if (p.action === "session") return auth.session(token);
  if (p.action === "organization") return auth.createOrganization(token, text(p.name));
  const client = auth.forProduct(token, text(p.product));
  const session = auth.forSession(token);
  switch (p.action) {
    case "branch": return session.createBranch(text(p.repo), text(p.name), head(p.from));
    case "protect-branch": return session.setBranchProtection(text(p.repo), text(p.name), p.protect === true ? true : p.protect === false ? false : invalid());
    case "delete-branch": return session.deleteBranch(text(p.repo), text(p.name), head(p.expectedHead));
    case "rename-branch": return session.renameBranch(text(p.repo), text(p.name), text(p.to), head(p.expectedHead));
    case "git-refs": return session.gitRefs(text(p.repo), gitService(p.service), text(p.expectedOrg));
    case "search": return session.search(text(p.repo), text(p.commit), text(p.query), p.limit === undefined ? undefined : typeof p.limit === "number" ? p.limit : invalid());
    case "tag": return session.createTag(text(p.repo), text(p.name), text(p.commit));
    case "revert": return session.revert(text(p.repo), { branch: text(p.branch), commit: text(p.commit), expectedHead: head(p.expectedHead), message: p.message === undefined ? undefined : text(p.message) });
    case "blame": return session.blame(text(p.repo), text(p.commit), text(p.path));
    case "archive": { const r = session.archive(text(p.repo), text(p.commit), text(p.folder)); return { files: r.files, bytes: r.bytes, content: Buffer.from(r.zip).toString("base64"), encoding: "base64" }; }
    case "compare": return session.compare(text(p.repo), text(p.base), text(p.head));
    case "file-history": return session.fileHistory(text(p.repo), text(p.branch), text(p.path), p.limit === undefined ? undefined : typeof p.limit === "number" ? p.limit : invalid());
    case "cherry-pick": return session.cherryPick(text(p.repo), { branch: text(p.branch), commit: text(p.commit), expectedHead: head(p.expectedHead), message: p.message === undefined ? undefined : text(p.message) });
    case "merge": return session.merge(text(p.repo), { source: text(p.source), target: text(p.target), expectedHead: head(p.expectedHead), message: p.message === undefined ? `Merge ${text(p.source)} into ${text(p.target)}` : text(p.message), resolutions: resolutions(p.resolutions) });
    case "fork": return session.fork(text(p.repo), text(p.name));
    case "star": return session.setStar(text(p.repo), flag(p.starred));
    case "watch": return session.setWatch(text(p.repo), flag(p.watching));
    case "open-pull": return session.openPullRequest(text(p.repo), { title: text(p.title), body: optionalText(p.body), base: text(p.base), head: text(p.head), draft: p.draft === undefined ? undefined : flag(p.draft) });
    case "pulls": return session.pullRequests(text(p.repo), pullState(p.state));
    case "pull": return session.pullRequest(text(p.repo), positive(p.number));
    case "pull-codeowners": return session.pullCodeOwners(text(p.repo), positive(p.number));
    case "comment-pull": return session.commentOnPullRequest(text(p.repo), positive(p.number), { path: text(p.path), line: positive(p.line), body: text(p.body) });
    case "resolve-pull-comment": return session.resolvePullComment(text(p.repo), positive(p.number), positive(p.comment), p.resolved as boolean);
    case "reply-pull-comment": return session.replyToPullComment(text(p.repo), positive(p.number), positive(p.comment), text(p.body));
    case "review-pull": return session.reviewPullRequest(text(p.repo), positive(p.number), { state: reviewState(p.state), body: optionalText(p.body) });
    case "ready-pull": return session.readyPullRequest(text(p.repo), positive(p.number));
    case "close-pull": return session.closePullRequest(text(p.repo), positive(p.number));
    case "merge-pull": return session.mergePullRequest(text(p.repo), positive(p.number), { method: pullMethod(p.method), expectedHead: head(p.expectedHead), message: optionalText(p.message) });
    case "open-issue": return session.openIssue(text(p.repo), { title: text(p.title), body: optionalText(p.body) });
    case "issues": return session.issues(text(p.repo), issueState(p.state));
    case "issue": return session.issue(text(p.repo), positive(p.number));
    case "comment-issue": return session.commentIssue(text(p.repo), positive(p.number), text(p.body));
    case "edit-issue": return session.editIssue(text(p.repo), positive(p.number), { title: p.title === undefined ? undefined : text(p.title), body: optionalText(p.body) });
    case "close-issue": return session.closeIssue(text(p.repo), positive(p.number), p.reason === undefined ? undefined : closeReason(p.reason));
    case "reopen-issue": return session.reopenIssue(text(p.repo), positive(p.number));
    case "labels": return session.labels(text(p.repo));
    case "create-label": return session.createLabel(text(p.repo), { name: text(p.name), color: optionalText(p.color), description: optionalText(p.description) });
    case "delete-label": return session.deleteLabel(text(p.repo), text(p.name));
    case "issue-labels": return session.setIssueLabels(text(p.repo), positive(p.number), stringList(p.labels));
    case "issue-assignees": return session.setIssueAssignees(text(p.repo), positive(p.number), stringList(p.assignees));
    case "milestones": return session.milestones(text(p.repo));
    case "create-milestone": return session.createMilestone(text(p.repo), { title: text(p.title), description: optionalText(p.description), dueOn: optionalText(p.dueOn) });
    case "issue-milestone": return session.setIssueMilestone(text(p.repo), positive(p.number), p.milestone === null ? null : text(p.milestone));
    case "wiki-pages": return session.wikiPages(text(p.repo));
    case "wiki-page": return session.wikiPage(text(p.repo), text(p.slug));
    case "save-wiki-page": return session.saveWikiPage(text(p.repo), { slug: p.slug === undefined ? undefined : text(p.slug), title: text(p.title), body: p.body === undefined ? undefined : typeof p.body === "string" ? p.body : invalid(), expectedRevision: p.expectedRevision === undefined ? undefined : positive(p.expectedRevision) });
    case "delete-wiki-page": return session.deleteWikiPage(text(p.repo), text(p.slug));
    case "members": return session.members();
    case "set-member": {
      if (p.memberRole !== null && !["reader", "writer", "admin", "owner"].includes(p.memberRole as string)) return invalid();
      return session.setMember(text(p.member), p.memberRole as Role | null);
    }
    case "audit": return session.audit(p.after === undefined ? undefined : typeof p.after === "number" ? p.after : invalid(), p.limit === undefined ? undefined : typeof p.limit === "number" ? p.limit : invalid());
    case "remove": return client.remove(text(p.repo), text(p.path), text(p.expectedHead), p.message === undefined ? undefined : text(p.message), p.branch === undefined ? undefined : text(p.branch));
    case "rename": return client.rename(text(p.repo), text(p.from), text(p.to), head(p.expectedHead), p.message === undefined ? undefined : text(p.message), p.branch === undefined ? undefined : text(p.branch));
    case "restore": return client.restore(text(p.repo), text(p.commit), text(p.path), head(p.expectedHead), p.message === undefined ? undefined : text(p.message), p.branch === undefined ? undefined : text(p.branch));
    case "provision": return auth.provision(token);
    case "token": return auth.issueToken(token);
    case "consent": return auth.consent(token, p.scopes as Scope[]);
    case "list": return client.repositories();
    case "create": return client.createRepository(text(p.name));
    case "rename-repository": return session.renameRepository(text(p.repo), text(p.name));
    case "set-repository-visibility": return session.setRepositoryVisibility(text(p.repo), text(p.visibility));
    case "delete-repository": return session.deleteRepository(text(p.repo), text(p.name));
    case "save": {
      return client.save(text(p.repo), text(p.path), content(p.content, p.encoding), head(p.expectedHead), p.message === undefined ? undefined : text(p.message), p.branch === undefined ? undefined : text(p.branch));
    }
    case "load": {
      if (p.encoding !== undefined && p.encoding !== "utf-8" && p.encoding !== "base64") return invalid();
      const bytes = client.load(text(p.repo), text(p.commit), text(p.path));
      if (p.encoding === "base64") return { content: Buffer.from(bytes).toString("base64"), encoding: "base64" };
      try { return { content: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }; }
      catch { throw new LabyrinthError("invalid", "Binary artifacts require base64 encoding"); }
    }
    case "commit": {
      if (!p.changes || typeof p.changes !== "object" || Array.isArray(p.changes)) return invalid();
      const changes: CommitInput["changes"] = Object.create(null);
      const entries = Object.entries(p.changes);
      if (!entries.length || entries.length > 1000) return invalid();
      for (const [path, value] of entries) {
        if (value === null) changes[path] = null;
        else if (typeof value === "string") changes[path] = value;
        else if (value && typeof value === "object" && !Array.isArray(value)) {
          const artifact = value as Record<string, unknown>;
          changes[path] = content(artifact.content, artifact.encoding);
        } else return invalid();
      }
      return client.commit(text(p.repo), { branch: p.branch === undefined ? "main" : text(p.branch), expectedHead: head(p.expectedHead), message: text(p.message), changes });
    }
    case "history": return client.history(text(p.repo), p.branch === undefined ? undefined : text(p.branch), p.limit === undefined ? undefined : typeof p.limit === "number" ? p.limit : invalid(), p.before === undefined ? undefined : text(p.before));
    case "diff": {
      if (p.patch !== undefined && typeof p.patch !== "boolean") return invalid();
      return client.diff(text(p.repo), head(p.from), text(p.to), { patch: p.patch === true });
    }
    default: return invalid();
  }
}
export const LABYRINTH_HTTP_LIMIT = 2 * 1024 * 1024;
export function labyrinthErrorStatus(error: unknown): number {
  return error instanceof LabyrinthError ? ({ forbidden: 403, not_found: 404, invalid: 400, conflict: 409, integrity: 500, capacity: 429 })[error.code] : error instanceof SyntaxError ? 400 : 500;
}
