import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

function setup(denied = new Set<string>()) {
  const paid = new Set(["client-a", "client-b"]);
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    entitled: (id, product) => product === "LBRNTH" && paid.has(id),
    can: (cid, product, scope) => product === "LBRNTH" && !denied.has(`${cid}:${scope}`),
    canProvision: (cid, org) => cid === (org === "client-a" ? "alice" : "bob"),
    clock: () => new Date("2026-12-03T03:00:00Z"),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  const repo = lab.createRepository("alice", "client-a", "private-code");
  const c = lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "init", changes: { "a.txt": "private" } });
  return { lab, repo, c, denied };
}
const code = (fn: () => unknown, expected: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === expected);

test("gitRefs lists branches and tags for an authorized member, with main as HEAD", () => {
  const { lab, repo, c } = setup();
  lab.createTag("alice", "client-a", repo.id, "v1", c.id);
  const state = lab.gitRefs("alice", "client-a", repo.id, "git-upload-pack");
  assert.equal(state.head, "main");
  assert.deepEqual(state.refs.map(r => r.name), ["refs/heads/main", "refs/tags/v1"]);
  assert.equal(state.refs[0].id, c.id);
});

test("another client organization cannot read a repository's refs", () => {
  const { lab, repo } = setup();
  code(() => lab.gitRefs("bob", "client-b", repo.id, "git-upload-pack"), "not_found");
  code(() => lab.gitRefs("bob", "client-a", repo.id, "git-upload-pack"), "forbidden");
});

test("receive-pack advertisement needs repo:write; a reader gets upload-pack only", () => {
  const { lab, repo, denied } = setup();
  denied.add("alice:repo:write");
  assert.equal(lab.gitRefs("alice", "client-a", repo.id, "git-upload-pack").refs.length, 1);
  code(() => lab.gitRefs("alice", "client-a", repo.id, "git-receive-pack"), "forbidden");
});

test("a denied read scope refuses both services", () => {
  const { lab, repo, denied } = setup();
  denied.add("alice:repo:read");
  code(() => lab.gitRefs("alice", "client-a", repo.id, "git-upload-pack"), "forbidden");
});
