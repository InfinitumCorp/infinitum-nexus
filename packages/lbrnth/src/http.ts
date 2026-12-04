import { labyrinthProduct } from "@infinitum/lbrnth-client";
import { CidLabyrinth } from "./auth.ts";
import type { CommitInput, MergeResolution, Role, Scope } from "./model.ts";
import { LabyrinthError } from "./model.ts";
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
    case "code-search": return session.searchCode(text(p.query), p.limit === undefined ? undefined : typeof p.limit === "number" ? p.limit : invalid());
    case "search": return session.search(text(p.repo), text(p.commit), text(p.query), p.limit === undefined ? undefined : typeof p.limit === "number" ? p.limit : invalid());
    case "tag": return session.createTag(text(p.repo), text(p.name), text(p.commit));
    case "revert": return session.revert(text(p.repo), { branch: text(p.branch), commit: text(p.commit), expectedHead: head(p.expectedHead), message: p.message === undefined ? undefined : text(p.message) });
    case "blame": return session.blame(text(p.repo), text(p.commit), text(p.path));
    case "archive": { const r = session.archive(text(p.repo), text(p.commit), text(p.folder)); return { files: r.files, bytes: r.bytes, content: Buffer.from(r.zip).toString("base64"), encoding: "base64" }; }
    case "compare": return session.compare(text(p.repo), text(p.base), text(p.head));
    case "file-history": return session.fileHistory(text(p.repo), text(p.branch), text(p.path), p.limit === undefined ? undefined : typeof p.limit === "number" ? p.limit : invalid());
    case "cherry-pick": return session.cherryPick(text(p.repo), { branch: text(p.branch), commit: text(p.commit), expectedHead: head(p.expectedHead), message: p.message === undefined ? undefined : text(p.message) });
    case "merge": return session.merge(text(p.repo), { source: text(p.source), target: text(p.target), expectedHead: head(p.expectedHead), message: p.message === undefined ? `Merge ${text(p.source)} into ${text(p.target)}` : text(p.message), resolutions: resolutions(p.resolutions) });
    case "code-scan": {
      // SARIF is a whole document, so it bypasses the 4000-character text() limit; the HTTP body limit and the
      // parser's 8 MiB ceiling still apply.
      if (typeof p.sarif !== "string" || p.sarif.length === 0) return invalid();
      return session.uploadCodeScan(text(p.repo), text(p.commit), p.sarif);
    }
    case "code-scans": return session.codeScans(text(p.repo), p.commit === undefined ? undefined : text(p.commit));
    case "commit-status": return session.setCommitStatus(text(p.repo), text(p.commit), { context: p.context, state: p.state, description: p.description });
    case "commit-statuses": return session.commitStatuses(text(p.repo), text(p.commit));
    case "dependency-alerts": return session.dependencyAlerts(text(p.repo), text(p.commit));
    // A secret value is one string of up to 16 KiB, so it bypasses the 4000-character text() limit; the HTTP body limit applies.
    case "secret-set": return session.setSecret(text(p.repo), p.name, p.value);
    case "secret-delete": return session.deleteSecret(text(p.repo), p.name);
    case "secrets": return session.secrets(text(p.repo));
    case "release-create": return session.createRelease(text(p.repo), { tag: p.tag, name: p.name, body: p.body, prerelease: p.prerelease });
    case "release-update": return session.updateRelease(text(p.repo), text(p.release), { name: p.name, body: p.body, prerelease: p.prerelease });
    case "release-delete": return session.deleteRelease(text(p.repo), text(p.release));
    case "releases": return session.releases(text(p.repo));
    // Asset content is base64 and up to 1 MiB, so it bypasses text(); the 2 MiB HTTP body limit still applies.
    case "release-asset-upload": return session.uploadReleaseAsset(text(p.repo), text(p.release), p.name, p.content);
    case "release-asset": return session.releaseAsset(text(p.repo), text(p.release), text(p.asset));
    // Package bytes are base64 and up to 1 MiB, so they bypass text(); the 2 MiB HTTP body limit still applies.
    case "package-publish": return session.publishPackage({ kind: p.kind, name: p.name, version: p.version, content: p.content });
    case "packages": return session.packages(p.kind);
    case "package-file": return session.packageFile(p.kind, p.name, p.version);
    // The npm packument lists tarball URLs under the origin the caller names; the origin is checked by the service.
    case "npm-packument": return session.npmPackument(p.name, text(p.origin));
    case "package-delete": return session.deletePackageVersion(p.kind, p.name, p.version);
    case "webhook-create": return session.createWebhook({ url: p.url, events: p.events });
    case "webhooks": return session.webhooks();
    case "webhook-delete": return session.deleteWebhook(p.id);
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
