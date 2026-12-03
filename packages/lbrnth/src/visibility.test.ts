import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

function setup(storage = new MemoryStorage()) {
  const opts: LabyrinthOptions = {
    storage,
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: (cid, org) => cid === (org === "client-a" ? "alice" : "bob"),
    clock: () => new Date("2026-12-03T06:00:00Z"),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  const repo = lab.createRepository("alice", "client-a", "service-code");
  return { lab, repo, opts, storage };
}
const error = (fn: () => unknown, code: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === code);
const auditActions = (lab: Labyrinth, cid: string, org: string) =>
  lab.audit(cid, org).map(e => e.action);

test("a new repository is private", () => {
  const { lab, repo } = setup();
  assert.equal(repo.visibility, "private");
  assert.equal(lab.repositories("alice", "client-a")[0].visibility, "private");
});

test("an administrator can set internal and public, and the change is audited", () => {
  const { lab, repo } = setup();
  assert.equal(lab.setRepositoryVisibility("alice", "client-a", repo.id, "internal").visibility, "internal");
  assert.equal(lab.setRepositoryVisibility("alice", "client-a", repo.id, "public").visibility, "public");
  assert.equal(lab.repositories("alice", "client-a")[0].visibility, "public");
  assert.ok(auditActions(lab, "alice", "client-a").includes("repository.visibility:internal"));
  assert.ok(auditActions(lab, "alice", "client-a").includes("repository.visibility:public"));
});

test("the visibility survives a reload from storage", () => {
  const { lab, repo, opts, storage } = setup();
  lab.setRepositoryVisibility("alice", "client-a", repo.id, "internal");
  const reloaded = new Labyrinth(opts);
  assert.equal(reloaded.repositories("alice", "client-a")[0].visibility, "internal");
  assert.equal(storage.load().find(o => o.id === "client-a")!.repositories[0].visibility, "internal");
});

test("unknown visibility values are refused and leave no audit entry", () => {
  const { lab, repo, storage } = setup();
  // Read the stored log directly: audit reads are themselves logged.
  const auditLength = () => storage.load().find(o => o.id === "client-a")!.audit.length;
  const before = auditLength();
  for (const bad of ["anyone", "*", "PUBLIC", "", "secret"]) {
    error(() => lab.setRepositoryVisibility("alice", "client-a", repo.id, bad), "invalid");
  }
  assert.equal(auditLength(), before);
  assert.equal(lab.repositories("alice", "client-a")[0].visibility, "private");
});

test("setting the value a repository already has is refused", () => {
  const { lab, repo } = setup();
  error(() => lab.setRepositoryVisibility("alice", "client-a", repo.id, "private"), "invalid");
});

test("a writer or reader cannot change visibility", () => {
  const { lab, repo } = setup();
  lab.setMember("alice", "client-a", "writer-1", "writer");
  lab.setMember("alice", "client-a", "reader-1", "reader");
  error(() => lab.setRepositoryVisibility("writer-1", "client-a", repo.id, "public"), "forbidden");
  error(() => lab.setRepositoryVisibility("reader-1", "client-a", repo.id, "public"), "forbidden");
  assert.equal(lab.repositories("alice", "client-a")[0].visibility, "private");
});

test("another organization cannot change or read a repository, even one set to public", () => {
  const { lab, repo } = setup();
  lab.setRepositoryVisibility("alice", "client-a", repo.id, "public");
  error(() => lab.setRepositoryVisibility("bob", "client-a", repo.id, "private"), "forbidden");
  error(() => lab.repositories("bob", "client-a"), "forbidden");
  error(() => lab.audit("bob", "client-a"), "forbidden");
  assert.equal(lab.repositories("alice", "client-a")[0].visibility, "public");
});

test("an unknown repository is not found", () => {
  const { lab } = setup();
  error(() => lab.setRepositoryVisibility("alice", "client-a", "00000000-0000-0000-0000-000000000000", "public"), "not_found");
});
