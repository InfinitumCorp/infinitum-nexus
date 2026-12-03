import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

/** A repository whose main branch names `reviewer-1` as owner of `secure/`. Writers: alice (owner), writer-1, reviewer-1. */
function setup(codeowners: string | null = "/secure/ @reviewer-1\n") {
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
  lab.setMember("alice", "client-a", "reviewer-1", "writer");
  const repo = lab.createRepository("alice", "client-a", "guarded");
  const changes: Record<string, string | null> = { "README.md": "hello\n", "secure/keep.txt": "keep\n" };
  if (codeowners !== null) changes["CODEOWNERS"] = codeowners;
  const first = lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "init", changes });
  lab.createBranch("alice", "client-a", repo.id, "feature", first.id);
  return { lab, repoId: repo.id, first };
}

const commitFeature = (lab: Labyrinth, repoId: string, expectedHead: string, changes: Record<string, string | null>) =>
  lab.commit("alice", "client-a", repoId, { branch: "feature", expectedHead, message: "feature work", changes });

const error = (fn: () => unknown, code: string) => {
  assert.throws(fn, (err: unknown) => err instanceof LabyrinthError && err.code === code);
};

test("a change under an owned path cannot merge until that owner approves", () => {
  const { lab, repoId, first } = setup();
  const f = commitFeature(lab, repoId, first.id, { "secure/key.txt": "rotated\n" });
  const pull = lab.openPullRequest("alice", "client-a", repoId, { title: "Rotate key", base: "main", head: "feature" });
  assert.notEqual(f.id, first.id);

  const before = lab.pullCodeOwners("alice", "client-a", repoId, pull.number);
  assert.equal(before.file, "CODEOWNERS");
  assert.deepEqual(before.changed, ["secure/key.txt"]);
  assert.deepEqual(before.gaps, [{ path: "secure/key.txt", owners: ["reviewer-1"] }]);

  const base = lab.pullRequest("alice", "client-a", repoId, pull.number).baseHead;
  error(() => lab.mergePullRequest("alice", "client-a", repoId, pull.number, { method: "merge", expectedHead: base }), "forbidden");

  // A writer who does not own the path does not satisfy the gate.
  lab.reviewPullRequest("writer-1", "client-a", repoId, pull.number, { state: "approved" });
  error(() => lab.mergePullRequest("alice", "client-a", repoId, pull.number, { method: "merge", expectedHead: base }), "forbidden");

  lab.reviewPullRequest("reviewer-1", "client-a", repoId, pull.number, { state: "approved" });
  assert.deepEqual(lab.pullCodeOwners("alice", "client-a", repoId, pull.number).gaps, []);
  const merged = lab.mergePullRequest("alice", "client-a", repoId, pull.number, { method: "merge", expectedHead: base });
  assert.ok(merged, "the merge goes through once the owner approved");
  assert.equal(lab.pullRequest("alice", "client-a", repoId, pull.number).pull.state, "merged");
});

test("a change outside owned paths needs no code-owner approval", () => {
  const { lab, repoId, first } = setup();
  commitFeature(lab, repoId, first.id, { "README.md": "hello again\n" });
  const pull = lab.openPullRequest("alice", "client-a", repoId, { title: "Docs", base: "main", head: "feature" });
  const report = lab.pullCodeOwners("alice", "client-a", repoId, pull.number);
  assert.deepEqual(report.changed, ["README.md"]);
  assert.deepEqual(report.gaps, []);
  const base = lab.pullRequest("alice", "client-a", repoId, pull.number).baseHead;
  lab.mergePullRequest("alice", "client-a", repoId, pull.number, { method: "merge", expectedHead: base });
});

test("the owners file is read from the base branch, so a pull request cannot change its own owners", () => {
  const { lab, repoId, first } = setup();
  // The feature branch rewrites CODEOWNERS to hand secure/ to writer-1. The base still names reviewer-1.
  commitFeature(lab, repoId, first.id, { "CODEOWNERS": "/secure/ @writer-1\n", "secure/key.txt": "x\n" });
  const pull = lab.openPullRequest("alice", "client-a", repoId, { title: "Self-owner", base: "main", head: "feature" });
  const report = lab.pullCodeOwners("alice", "client-a", repoId, pull.number);
  assert.deepEqual(report.gaps, [{ path: "secure/key.txt", owners: ["reviewer-1"] }]);
});

test("without a CODEOWNERS file the gate does not apply", () => {
  const { lab, repoId, first } = setup(null);
  commitFeature(lab, repoId, first.id, { "secure/key.txt": "x\n" });
  const pull = lab.openPullRequest("alice", "client-a", repoId, { title: "No owners", base: "main", head: "feature" });
  assert.deepEqual(lab.pullCodeOwners("alice", "client-a", repoId, pull.number), { file: null, changed: [], gaps: [] });
  const base = lab.pullRequest("alice", "client-a", repoId, pull.number).baseHead;
  lab.mergePullRequest("alice", "client-a", repoId, pull.number, { method: "merge", expectedHead: base });
});

test("another organization cannot read a pull request's code-owner report", () => {
  const { lab, repoId, first } = setup();
  commitFeature(lab, repoId, first.id, { "secure/key.txt": "x\n" });
  const pull = lab.openPullRequest("alice", "client-a", repoId, { title: "Isolation", base: "main", head: "feature" });
  error(() => lab.pullCodeOwners("bob", "client-b", repoId, pull.number), "not_found");
});
