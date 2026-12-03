import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

function options(storage = new MemoryStorage()): LabyrinthOptions {
  return {
    storage,
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: (cid, org) => cid === (org === "client-a" ? "alice" : "bob"),
    clock: () => new Date("2026-12-03T06:00:00Z"),
  };
}

function setup() {
  const opts = options();
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  lab.setMember("alice", "client-a", "carol", "writer");
  lab.setMember("alice", "client-a", "dave", "reader");
  const repo = lab.createRepository("alice", "client-a", "service-code");
  lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "first", changes: { "README.md": "hello\n" } });
  return { lab, repo, opts };
}

const error = (fn: () => unknown, code: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === code);
const actions = (lab: Labyrinth, cid: string, org: string) => lab.audit(cid, org).map(e => e.action);
const stored = (lab: Labyrinth, id: string) => lab.repositories("alice", "client-a").find(r => r.id === id)!;

test("a fork copies commits, branches and tags, starts private, and records its source", () => {
  const { lab, repo } = setup();
  const fork = lab.forkRepository("carol", "client-a", repo.id, "service-code-fork");
  assert.notEqual(fork.id, repo.id);
  assert.equal(fork.visibility, "private");
  assert.equal(fork.forkOf, repo.id);
  assert.equal(stored(lab, fork.id).forkOf, repo.id);
  assert.deepEqual(fork.branches, stored(lab, repo.id).branches);
  assert.ok(actions(lab, "alice", "client-a").includes("repository.fork"));
});

test("a fork does not inherit stars, watchers or protection, and later commits stay separate", () => {
  const { lab, repo } = setup();
  lab.setStar("alice", "client-a", repo.id, true);
  lab.setWatch("alice", "client-a", repo.id, true);
  lab.setBranchProtection("alice", "client-a", repo.id, "main", true);
  const fork = lab.forkRepository("carol", "client-a", repo.id, "copy");
  assert.equal(fork.starCount, 0);
  assert.equal(fork.watcherCount, 0);
  assert.deepEqual(fork.protectedBranches, []);
  const sourceHead = stored(lab, repo.id).branches.main;
  lab.commit("carol", "client-a", fork.id, { branch: "main", expectedHead: fork.branches.main, message: "fork change", changes: { "x.txt": "x" } });
  assert.equal(stored(lab, repo.id).branches.main, sourceHead);
  assert.notEqual(stored(lab, fork.id).branches.main, sourceHead);
});

test("forks are refused for readers, for outsiders, and across organizations", () => {
  const { lab, repo } = setup();
  error(() => lab.forkRepository("dave", "client-a", repo.id, "nope"), "forbidden");
  error(() => lab.forkRepository("bob", "client-b", repo.id, "nope"), "not_found");
  error(() => lab.forkRepository("bob", "client-a", repo.id, "nope"), "forbidden");
});

test("a fork needs a free name and a known source", () => {
  const { lab, repo } = setup();
  error(() => lab.forkRepository("carol", "client-a", repo.id, "service-code"), "conflict");
  error(() => lab.forkRepository("carol", "client-a", "00000000-0000-0000-0000-000000000000", "fresh"), "not_found");
});

test("a reader can star and watch; the state is idempotent and the counts are shown", () => {
  const { lab, repo } = setup();
  assert.deepEqual(lab.setStar("dave", "client-a", repo.id, true), { starred: true, starCount: 1 });
  assert.deepEqual(lab.setStar("dave", "client-a", repo.id, true), { starred: true, starCount: 1 });
  assert.deepEqual(lab.setStar("alice", "client-a", repo.id, true), { starred: true, starCount: 2 });
  assert.deepEqual(lab.setStar("dave", "client-a", repo.id, false), { starred: false, starCount: 1 });
  assert.deepEqual(lab.setWatch("dave", "client-a", repo.id, true), { watching: true, watcherCount: 1 });
  assert.equal(stored(lab, repo.id).starCount, 1);
  assert.equal(stored(lab, repo.id).watcherCount, 1);
  assert.ok(actions(lab, "alice", "client-a").includes("repository.star"));
  assert.ok(actions(lab, "alice", "client-a").includes("repository.watch"));
});

test("stars and watchers stay inside their organization", () => {
  const { lab, repo } = setup();
  error(() => lab.setStar("bob", "client-b", repo.id, true), "not_found");
  error(() => lab.setWatch("bob", "client-a", repo.id, true), "forbidden");
  assert.equal(stored(lab, repo.id).starCount, 0);
});

test("stars and watches survive a reload from storage", () => {
  const { lab, repo, opts } = setup();
  lab.setStar("alice", "client-a", repo.id, true);
  lab.setWatch("alice", "client-a", repo.id, true);
  const reloaded = new Labyrinth(opts);
  const summary = stored(reloaded, repo.id);
  assert.equal(summary.starCount, 1);
  assert.equal(summary.watcherCount, 1);
});
