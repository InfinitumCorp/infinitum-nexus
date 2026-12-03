import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

function setup() {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    entitled: () => true,
    can: () => true,
    canProvision: (cid, org) => cid === (org === "client-a" ? "alice" : "bob"),
    clock: () => new Date("2026-12-03T06:00:00Z"),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  lab.setMember("alice", "client-a", "writer-1", "writer");
  lab.setMember("alice", "client-a", "reader-1", "reader");
  lab.setMember("alice", "client-a", "reviewer-1", "writer");
  const repo = lab.createRepository("alice", "client-a", "service-code");
  const first = lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "init", changes: { "a.txt": "one\n" } });
  lab.createBranch("alice", "client-a", repo.id, "feature", first.id);
  lab.commit("alice", "client-a", repo.id, { branch: "feature", expectedHead: first.id, message: "feature work", changes: { "b.txt": "two\n" } });
  return { lab, repo, first };
}
const error = (fn: () => unknown, code: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === code);
const open = (lab: Labyrinth, repoId: string, cid = "alice") =>
  lab.openPullRequest(cid, "client-a", repoId, { title: "Add b", base: "main", head: "feature" });

test("a writer opens a pull request; numbers count up per repository", () => {
  const { lab, repo } = setup();
  const pr = open(lab, repo.id);
  assert.equal(pr.number, 1);
  assert.equal(pr.state, "open");
  assert.equal(pr.draft, false);
  assert.equal(lab.pullRequests("alice", "client-a", repo.id, "open").length, 1);
});

test("a reader cannot open a pull request", () => {
  const { lab, repo } = setup();
  error(() => open(lab, repo.id, "reader-1"), "forbidden");
});

test("one open pull request per base and head; same commit is refused", () => {
  const { lab, repo, first } = setup();
  open(lab, repo.id);
  error(() => open(lab, repo.id), "conflict");
  lab.createBranch("alice", "client-a", repo.id, "same", first.id);
  error(() => lab.openPullRequest("alice", "client-a", repo.id, { title: "x", base: "main", head: "same" }), "invalid");
});

test("another organization cannot read or act on a pull request", () => {
  const { lab, repo } = setup();
  open(lab, repo.id);
  error(() => lab.pullRequests("bob", "client-a", repo.id), "forbidden");
  error(() => lab.pullRequest("bob", "client-a", repo.id, 1), "forbidden");
  error(() => lab.closePullRequest("bob", "client-a", repo.id, 1), "forbidden");
});

test("the author cannot approve; a reviewer can; changes requested blocks the merge", () => {
  const { lab, repo } = setup();
  open(lab, repo.id);
  error(() => lab.reviewPullRequest("alice", "client-a", repo.id, 1, { state: "approved" }), "forbidden");
  lab.reviewPullRequest("reviewer-1", "client-a", repo.id, 1, { state: "changes_requested", body: "rename" });
  error(() => lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "merge", expectedHead: lab.pullRequest("alice", "client-a", repo.id, 1).baseHead }), "conflict");
  lab.reviewPullRequest("reviewer-1", "client-a", repo.id, 1, { state: "approved" });
  assert.equal(lab.pullRequest("alice", "client-a", repo.id, 1).pull.reviews.length, 2);
});

test("a fast-forward merge moves the base and closes the pull request", () => {
  const { lab, repo, first } = setup();
  open(lab, repo.id);
  const result = lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "merge", expectedHead: first.id });
  assert.equal(result.status, "fast-forward");
  const pr = lab.pullRequest("alice", "client-a", repo.id, 1).pull;
  assert.equal(pr.state, "merged");
  assert.equal(pr.mergeMethod, "merge");
  assert.equal(pr.mergedCommit, result.status === "fast-forward" ? result.commit.id : "");
  error(() => lab.closePullRequest("alice", "client-a", repo.id, 1), "conflict");
});

test("squash writes one commit with no second parent and the head tree", () => {
  const { lab, repo, first } = setup();
  lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: first.id, message: "main work", changes: { "c.txt": "three\n" } });
  open(lab, repo.id);
  const main = lab.pullRequest("alice", "client-a", repo.id, 1).baseHead;
  const result = lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "squash", expectedHead: main, message: "Squash b" });
  assert.equal(result.status, "merged");
  if (result.status !== "merged") return;
  assert.equal(result.commit.merged, undefined);
  assert.equal(result.commit.parent, main);
  assert.deepEqual(Object.keys(result.commit.tree).sort(), ["a.txt", "b.txt", "c.txt"]);
});

test("rebase fast-forwards only and refuses when the head does not contain the base", () => {
  const { lab, repo, first } = setup();
  lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: first.id, message: "main work", changes: { "c.txt": "three\n" } });
  open(lab, repo.id);
  const main = lab.pullRequest("alice", "client-a", repo.id, 1).baseHead;
  error(() => lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "rebase", expectedHead: main }), "conflict");
  assert.equal(lab.pullRequest("alice", "client-a", repo.id, 1).pull.state, "open");
});

test("a protected base needs an approval, and a draft cannot be merged", () => {
  const { lab, repo, first } = setup();
  lab.setBranchProtection("alice", "client-a", repo.id, "main", true);
  open(lab, repo.id);
  error(() => lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "merge", expectedHead: first.id }), "forbidden");
  lab.reviewPullRequest("reviewer-1", "client-a", repo.id, 1, { state: "approved" });
  lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "merge", expectedHead: first.id });
  assert.equal(lab.pullRequest("alice", "client-a", repo.id, 1).pull.state, "merged");
});

test("a draft is not mergeable until marked ready; closing is final", () => {
  const { lab, repo, first } = setup();
  lab.openPullRequest("alice", "client-a", repo.id, { title: "Draft b", base: "main", head: "feature", draft: true });
  error(() => lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "merge", expectedHead: first.id }), "conflict");
  lab.readyPullRequest("alice", "client-a", repo.id, 1);
  lab.closePullRequest("alice", "client-a", repo.id, 1);
  error(() => lab.mergePullRequest("alice", "client-a", repo.id, 1, { method: "merge", expectedHead: first.id }), "conflict");
});
