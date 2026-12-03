import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { checkLabelColor, checkLabelName, closingIssueNumbers, issueMentions } from "./issues.ts";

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
  const repo = lab.createRepository("alice", "client-a", "service-code");
  const first = lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "init", changes: { "a.txt": "one\n" } });
  lab.createBranch("alice", "client-a", repo.id, "feature", first.id);
  lab.commit("alice", "client-a", repo.id, { branch: "feature", expectedHead: first.id, message: "feature work", changes: { "b.txt": "two\n" } });
  return { lab, repo, first };
}
const error = (fn: () => unknown, code: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === code);

test("closing keywords name the issues a merge closes", () => {
  assert.deepEqual(closingIssueNumbers("Fixes #4, closes #7 and Resolved #4"), [4, 7]);
  assert.deepEqual(closingIssueNumbers("close: #12"), [12]);
  assert.deepEqual(closingIssueNumbers("related to #3 and see #9"), []);
  assert.deepEqual(closingIssueNumbers("fix #0 and fixes #99999999999"), []);
});

test("mentions skip words glued to a hash and read every other #N once", () => {
  assert.deepEqual(issueMentions("see #2, #2 and #5; abc#9 is not one"), [2, 5]);
});

test("label names and colors are checked before they are stored", () => {
  assert.equal(checkLabelName("  bug  "), "bug");
  assert.throws(() => checkLabelName("a,b"), LabyrinthError);
  assert.throws(() => checkLabelName(""), LabyrinthError);
  assert.equal(checkLabelColor("#FF00aa"), "ff00aa");
  assert.throws(() => checkLabelColor("red"), LabyrinthError);
});

test("a reader can open and comment on an issue, but cannot label it", () => {
  const { lab, repo } = setup();
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Crash on start" });
  assert.equal(issue.number, 1, "the first number of the repository's shared issue and pull request sequence");
  lab.commentIssue("reader-1", "client-a", repo.id, issue.number, "Seen on v2");
  error(() => lab.createLabel("reader-1", "client-a", repo.id, { name: "bug" }), "forbidden");
  error(() => lab.setIssueLabels("reader-1", "client-a", repo.id, issue.number, []), "forbidden");
});

test("only the author or a writer may edit or close an issue", () => {
  const { lab, repo } = setup();
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Typo" });
  lab.editIssue("reader-1", "client-a", repo.id, issue.number, { title: "Typo in readme" });
  assert.equal(lab.closeIssue("writer-1", "client-a", repo.id, issue.number).state, "closed");
  error(() => lab.closeIssue("writer-1", "client-a", repo.id, issue.number), "conflict");
});

test("a second reader cannot edit or close someone else's issue", () => {
  const { lab, repo } = setup();
  lab.setMember("alice", "client-a", "reader-2", "reader");
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Typo" });
  error(() => lab.editIssue("reader-2", "client-a", repo.id, issue.number, { title: "mine now" }), "forbidden");
  error(() => lab.closeIssue("reader-2", "client-a", repo.id, issue.number), "forbidden");
  assert.equal(lab.issue("alice", "client-a", repo.id, issue.number).issue.title, "Typo");
});

test("labels must exist on the repository, and deleting one removes it everywhere", () => {
  const { lab, repo } = setup();
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Slow page" });
  error(() => lab.setIssueLabels("writer-1", "client-a", repo.id, issue.number, ["bug"]), "not_found");
  lab.createLabel("writer-1", "client-a", repo.id, { name: "bug", color: "d73a4a" });
  error(() => lab.createLabel("writer-1", "client-a", repo.id, { name: "BUG" }), "conflict");
  assert.deepEqual(lab.setIssueLabels("writer-1", "client-a", repo.id, issue.number, ["bug"]).labels, ["bug"]);
  lab.deleteLabel("writer-1", "client-a", repo.id, "bug");
  assert.deepEqual(lab.issues("alice", "client-a", repo.id)[0].labels, []);
});

test("assignees must be members of this organization; another organization's member is refused", () => {
  const { lab, repo } = setup();
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Assign me" });
  assert.deepEqual(lab.setIssueAssignees("writer-1", "client-a", repo.id, issue.number, ["reader-1"]).assignees, ["reader-1"]);
  error(() => lab.setIssueAssignees("writer-1", "client-a", repo.id, issue.number, ["bob"]), "invalid");
});

test("a milestone is set by title and cleared with null", () => {
  const { lab, repo } = setup();
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Ship it" });
  lab.createMilestone("writer-1", "client-a", repo.id, { title: "v1.0", dueOn: "2026-12-31" });
  assert.equal(lab.setIssueMilestone("writer-1", "client-a", repo.id, issue.number, "v1.0").milestone, "v1.0");
  assert.equal(lab.setIssueMilestone("writer-1", "client-a", repo.id, issue.number, null).milestone, undefined);
  error(() => lab.setIssueMilestone("writer-1", "client-a", repo.id, issue.number, "v9"), "not_found");
  error(() => lab.createMilestone("writer-1", "client-a", repo.id, { title: "bad", dueOn: "31/12/2026" }), "invalid");
});

test("another organization cannot read, comment on or label an issue", () => {
  const { lab, repo } = setup();
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Private" });
  error(() => lab.issues("bob", "client-a", repo.id), "forbidden");
  error(() => lab.issue("bob", "client-a", repo.id, issue.number), "forbidden");
  error(() => lab.commentIssue("bob", "client-a", repo.id, issue.number, "hi"), "forbidden");
  error(() => lab.setIssueLabels("bob", "client-a", repo.id, issue.number, []), "forbidden");
});

test("a merged pull request closes the open issues its text names, in the same repository only", () => {
  const { lab, repo, first } = setup();
  const issue = lab.openIssue("reader-1", "client-a", repo.id, { title: "Add b.txt" });
  const other = lab.createRepository("alice", "client-a", "other");
  lab.commit("alice", "client-a", other.id, { branch: "main", expectedHead: null, message: "init", changes: { "x.txt": "x\n" } });
  const pr = lab.openPullRequest("writer-1", "client-a", repo.id, { title: "Add b", body: `Fixes #${issue.number}; closes #999`, base: "main", head: "feature" });
  lab.mergePullRequest("writer-1", "client-a", repo.id, pr.number, { method: "merge", expectedHead: first.id });
  const closed = lab.issue("alice", "client-a", repo.id, issue.number).issue;
  assert.equal(closed.state, "closed");
  assert.equal(closed.closeReason, "completed");
  assert.equal(closed.closedByPull, pr.number);
  assert.equal(lab.issues("alice", "client-a", repo.id, "all").length, 1);
});

test("reopening an issue clears its close details", () => {
  const { lab, repo } = setup();
  const issue = lab.openIssue("writer-1", "client-a", repo.id, { title: "Flaky" });
  lab.closeIssue("writer-1", "client-a", repo.id, issue.number, "not_planned");
  const reopened = lab.reopenIssue("writer-1", "client-a", repo.id, issue.number);
  assert.equal(reopened.state, "open");
  assert.equal(reopened.closeReason, undefined);
  assert.equal(reopened.closedAt, undefined);
});
