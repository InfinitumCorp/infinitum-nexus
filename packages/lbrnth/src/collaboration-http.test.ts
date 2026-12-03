import { test } from "node:test";
import assert from "node:assert/strict";
import { labyrinthCommand } from "./http.ts";
import { authenticatedSetup } from "./test-setup.ts";
import { LabyrinthError } from "./model.ts";

const error = (fn: () => unknown, code?: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && (code === undefined || e.code === code));

async function setupRepo() {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body }) as any;
  const repo = send({ action: "create", name: "collab-http" });
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } });
  send({ action: "branch", repo: repo.id, name: "feature", from: base.id });
  send({ action: "commit", repo: repo.id, branch: "feature", expectedHead: base.id, message: "f", changes: { "f.txt": "f" } });
  return { s, send, repo, base };
}

test("HTTP pull request flow: open, read, list and squash-merge through the CID session", async () => {
  const { send, repo } = await setupRepo();
  const pull = send({ action: "open-pull", repo: repo.id, title: "Add f", base: "main", head: "feature" });
  assert.equal(pull.number, 1);
  assert.equal(send({ action: "pulls", repo: repo.id, state: "open" }).length, 1);
  assert.equal(send({ action: "pull", repo: repo.id, number: 1 }).pull.number, 1);
  const mainHead = send({ action: "history", repo: repo.id, branch: "main", limit: 1 })[0].id;
  const merged = send({ action: "merge-pull", repo: repo.id, number: 1, method: "squash", expectedHead: mainHead });
  assert.equal(merged.status, "merged");
  assert.equal(send({ action: "pulls", repo: repo.id, state: "merged" }).length, 1);
});

test("HTTP issues: open, comment, edit, close with a reason, reopen, labels and milestones", async () => {
  const { send, repo } = await setupRepo();
  const issue = send({ action: "open-issue", repo: repo.id, title: "Bug", body: "" });
  assert.equal(typeof issue.number, "number");
  send({ action: "comment-issue", repo: repo.id, number: issue.number, body: "seen" });
  assert.equal(send({ action: "issue", repo: repo.id, number: issue.number }).issue.comments.length, 1);
  send({ action: "edit-issue", repo: repo.id, number: issue.number, title: "Bug renamed" });
  const closed = send({ action: "close-issue", repo: repo.id, number: issue.number, reason: "not_planned" });
  assert.equal(closed.state, "closed");
  assert.equal(send({ action: "issues", repo: repo.id, state: "closed" }).length, 1);
  assert.equal(send({ action: "reopen-issue", repo: repo.id, number: issue.number }).state, "open");
  send({ action: "create-label", repo: repo.id, name: "bug", color: "d73a4a" });
  assert.ok(send({ action: "labels", repo: repo.id }).some((l: { name: string }) => l.name === "bug"));
  assert.deepEqual(send({ action: "issue-labels", repo: repo.id, number: issue.number, labels: ["bug"] }).labels, ["bug"]);
  send({ action: "create-milestone", repo: repo.id, title: "v1" });
  assert.equal(send({ action: "issue-milestone", repo: repo.id, number: issue.number, milestone: "v1" }).milestone, "v1");
  send({ action: "delete-label", repo: repo.id, name: "bug" });
});

test("HTTP fork, star and watch: same-organization fork starts private; star and watch are idempotent", async () => {
  const { send, repo } = await setupRepo();
  const fork = send({ action: "fork", repo: repo.id, name: "collab-http-fork" });
  assert.equal(fork.forkOf, repo.id);
  assert.equal(fork.visibility, "private");
  assert.equal(send({ action: "star", repo: repo.id, starred: true }).starCount, 1);
  assert.equal(send({ action: "star", repo: repo.id, starred: true }).starCount, 1);
  assert.equal(send({ action: "watch", repo: repo.id, watching: true }).watcherCount, 1);
  assert.equal(send({ action: "star", repo: repo.id, starred: false }).starCount, 0);
});

test("HTTP collaboration commands refuse identity claims and malformed input", async () => {
  const { send, repo } = await setupRepo();
  error(() => send({ action: "open-pull", repo: repo.id, title: "x", base: "main", head: "feature", cid: "someone-else" }));
  error(() => send({ action: "pull", repo: repo.id, number: 0 }), "invalid");
  error(() => send({ action: "pull", repo: repo.id, number: 1.5 }), "invalid");
  error(() => send({ action: "pulls", repo: repo.id, state: "bogus" }), "invalid");
  error(() => send({ action: "merge-pull", repo: repo.id, number: 1, method: "fast-forward", expectedHead: null }), "invalid");
  error(() => send({ action: "review-pull", repo: repo.id, number: 1, state: "lgtm" }), "invalid");
  error(() => send({ action: "issue-labels", repo: repo.id, number: 1, labels: [1] }), "invalid");
  error(() => send({ action: "star", repo: repo.id, starred: "yes" }), "invalid");
});

test("HTTP collaboration commands never cross organizations", async () => {
  const { send, repo } = await setupRepo();
  const other = await authenticatedSetup();
  const foreign = (body: Record<string, unknown>) => labyrinthCommand(other.auth, other.token, { product: "veil", ...body });
  error(() => foreign({ action: "pulls", repo: repo.id, state: "all" }));
  error(() => foreign({ action: "issues", repo: repo.id, state: "all" }));
  error(() => foreign({ action: "fork", repo: repo.id, name: "stolen" }));
  error(() => foreign({ action: "star", repo: repo.id, starred: true }));
  assert.equal(send({ action: "issues", repo: repo.id, state: "all" }).length, 0);
});

test("HTTP pull-codeowners reports the owner gap for a changed path until its owner approves", async () => {
  const { s, send, repo, base } = await setupRepo();
  // main gains a CODEOWNERS file that names the session's own client as owner of f.txt, then the pull request opens.
  const owner = s.account.cid;
  send({ action: "commit", repo: repo.id, branch: "main", expectedHead: base.id, message: "owners", changes: { CODEOWNERS: `/f.txt @${owner}\n` } });
  const pull = send({ action: "open-pull", repo: repo.id, title: "Add f", base: "main", head: "feature" });
  const report = send({ action: "pull-codeowners", repo: repo.id, number: pull.number });
  // HTTP paths live under products/<product>/; the owners file of that namespace governs them.
  assert.equal(report.file, "products/veil/CODEOWNERS");
  assert.deepEqual(report.changed, ["products/veil/f.txt"]);
  assert.deepEqual(report.gaps, [{ path: "products/veil/f.txt", owners: [owner] }]);
  error(() => send({ action: "pull-codeowners", repo: repo.id, number: 99 }), "not_found");
});
