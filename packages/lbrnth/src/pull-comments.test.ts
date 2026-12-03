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
  const repo = lab.createRepository("alice", "client-a", "review-code");
  const first = lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "init", changes: { "a.txt": "one\n" } });
  lab.createBranch("alice", "client-a", repo.id, "feature", first.id);
  lab.commit("alice", "client-a", repo.id, { branch: "feature", expectedHead: first.id, message: "feature work", changes: { "src/b.ts": "two\n" } });
  lab.openPullRequest("alice", "client-a", repo.id, { title: "Add b", base: "main", head: "feature" });
  return { lab, repo };
}
const error = (fn: () => unknown, code: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === code);
const note = { path: "src/b.ts", line: 1, body: "Name this constant." };

test("a reader adds an inline comment on a file at the head, numbered per pull request", () => {
  const { lab, repo } = setup();
  const pr = lab.commentOnPullRequest("reader-1", "client-a", repo.id, 1, note);
  assert.equal(pr.comments?.length, 1);
  assert.deepEqual({ ...pr.comments![0], at: undefined }, { id: 1, cid: "reader-1", path: "src/b.ts", line: 1, body: note.body, at: undefined, resolved: false });
  const second = lab.commentOnPullRequest("alice", "client-a", repo.id, 1, { ...note, line: 2, body: "Second." });
  assert.deepEqual(second.comments!.map(c => c.id), [1, 2]);
});

test("a comment must point at a file that exists at the head", () => {
  const { lab, repo } = setup();
  error(() => lab.commentOnPullRequest("alice", "client-a", repo.id, 1, { ...note, path: "missing.ts" }), "invalid");
  // a.txt was committed before the branch point, so it is also at the head
  assert.equal(lab.commentOnPullRequest("alice", "client-a", repo.id, 1, { ...note, path: "a.txt" }).comments?.length, 1);
});

test("paths, lines and bodies are validated", () => {
  const { lab, repo } = setup();
  for (const bad of [{ path: "../etc/passwd" }, { path: "" }, { line: 0 }, { line: 1.5 }, { line: 1_000_001 }, { body: "   " }, { body: "x".repeat(65537) }]) {
    error(() => lab.commentOnPullRequest("alice", "client-a", repo.id, 1, { ...note, ...bad } as typeof note), "invalid");
  }
});

test("a comment cannot be added to a closed pull request", () => {
  const { lab, repo } = setup();
  lab.closePullRequest("alice", "client-a", repo.id, 1);
  error(() => lab.commentOnPullRequest("alice", "client-a", repo.id, 1, note), "conflict");
});

test("an outsider from another organization cannot comment or read the comments", () => {
  const { lab, repo } = setup();
  error(() => lab.commentOnPullRequest("bob", "client-b", repo.id, 1, note), "not_found");
  assert.equal(lab.pullRequest("alice", "client-a", repo.id, 1).pull.comments, undefined);
});

test("resolving: the author or a writer may resolve; another reader may not", () => {
  const { lab, repo } = setup();
  lab.setMember("alice", "client-a", "reader-2", "reader");
  lab.commentOnPullRequest("reader-1", "client-a", repo.id, 1, note);
  assert.equal(lab.resolvePullComment("reader-1", "client-a", repo.id, 1, 1, true).comments![0].resolved, true);
  assert.equal(lab.resolvePullComment("reader-1", "client-a", repo.id, 1, 1, false).comments![0].resolved, false);
  error(() => lab.resolvePullComment("reader-2", "client-a", repo.id, 1, 1, true), "forbidden");
  assert.equal(lab.resolvePullComment("writer-1", "client-a", repo.id, 1, 1, true).comments![0].resolved, true);
  error(() => lab.resolvePullComment("writer-1", "client-a", repo.id, 1, 9, true), "not_found");
});
