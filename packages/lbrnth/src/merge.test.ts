import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions, MergeResult } from "./index.ts";
import { commitHash } from "./integrity.ts";
import { labyrinthCommand } from "./http.ts";
import { authenticatedSetup } from "./test-setup.ts";

function setup() {
  const storage = new MemoryStorage();
  const opts: LabyrinthOptions = {
    storage, entitled: id => id === "client-a", can: () => true, canProvision: () => true,
    clock: () => new Date("2026-12-02T09:00:00Z"),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  const repo = lab.createRepository("alice", "client-a", "code");
  const sdk = lab.forClient("alice", "client-a");
  const base = sdk.commit(repo.id, { branch: "main", expectedHead: null, message: "base", changes: { "a.txt": "a0", "b.txt": "b0", "c.bin": Uint8Array.of(0, 1, 2) } });
  sdk.createBranch(repo.id, "feature", base.id);
  return { lab, repo, sdk, base, storage, opts };
}
const head = (s: ReturnType<typeof setup>, branch: string) => s.sdk.repositories()[0].branches[branch];
const text = (s: ReturnType<typeof setup>, commit: string, path: string) => Buffer.from(s.sdk.readFile(s.repo.id, commit, path)).toString();
const merged = (r: MergeResult) => { if (r.status === "conflict") throw new Error(`unexpected conflict ${r.conflicts}`); return r.commit; };
const error = (fn: () => unknown, code: LabyrinthError["code"]) => assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === code);

test("merge fast-forwards a target that has not moved", () => {
  const s = setup();
  const f = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "a.txt": "a1" } });
  const r = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: s.base.id, message: "merge" });
  assert.equal(r.status, "fast-forward");
  assert.equal(merged(r).id, f.id);
  assert.equal(head(s, "main"), f.id);
  assert.equal(r.base, s.base.id);
});

test("merge reports up-to-date and writes nothing when target already contains source", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "a1" } });
  const r = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge" });
  assert.equal(r.status, "up-to-date");
  assert.equal(head(s, "main"), m.id);
});

test("diverged branches merge file by file with two parents and byte-exact binaries", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "a-main", "new-main.txt": "nm" } });
  const f = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "b.txt": null, "c.bin": Uint8Array.of(9, 255, 0), "new-feature.txt": "nf" } });
  const r = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "Merge feature" });
  assert.equal(r.status, "merged");
  const c = merged(r);
  assert.equal(c.parent, m.id); assert.equal(c.merged, f.id); assert.equal(r.base, s.base.id);
  assert.equal(c.id, commitHash(c));
  assert.deepEqual(Object.keys(c.tree).sort(), ["a.txt", "c.bin", "new-feature.txt", "new-main.txt"]);
  assert.equal(text(s, c.id, "a.txt"), "a-main");
  assert.deepEqual([...s.sdk.readFile(s.repo.id, c.id, "c.bin")], [9, 255, 0]);
  assert.equal(head(s, "main"), c.id);
  // History follows first parents; the merged branch stays intact.
  assert.deepEqual(s.sdk.history(s.repo.id, "main").map(x => x.id), [c.id, m.id, s.base.id]);
  assert.equal(head(s, "feature"), f.id);
  // A later merge of the same branch is up to date; merging main back fast-forwards feature.
  assert.equal(s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: c.id, message: "again" }).status, "up-to-date");
  assert.equal(s.sdk.merge(s.repo.id, { source: "main", target: "feature", expectedHead: f.id, message: "back" }).status, "fast-forward");
});

test("identical changes on both sides merge cleanly; different changes conflict and write nothing", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "same", "b.txt": "b-main" } });
  s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "a.txt": "same", "b.txt": null } });
  const before = s.sdk.repositories()[0];
  const r = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge" });
  assert.deepEqual(r, { status: "conflict", conflicts: ["b.txt"], base: s.base.id });
  assert.deepEqual(s.sdk.repositories()[0].branches, before.branches);
});

test("merge guards the target head, branch names and empty sources", () => {
  const s = setup();
  s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "a.txt": "a1" } });
  error(() => s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: null, message: "m" }), "conflict");
  error(() => s.sdk.merge(s.repo.id, { source: "missing", target: "main", expectedHead: s.base.id, message: "m" }), "not_found");
  error(() => s.sdk.merge(s.repo.id, { source: "main", target: "main", expectedHead: s.base.id, message: "m" }), "invalid");
  error(() => s.sdk.merge(s.repo.id, { source: "../x", target: "main", expectedHead: s.base.id, message: "m" }), "invalid");
  s.sdk.createBranch(s.repo.id, "empty", null);
  error(() => s.sdk.merge(s.repo.id, { source: "empty", target: "main", expectedHead: s.base.id, message: "m" }), "invalid");
  // An empty target simply takes the source head.
  const r = s.sdk.merge(s.repo.id, { source: "main", target: "empty", expectedHead: null, message: "m" });
  assert.equal(r.status, "fast-forward");
});

test("merge commits survive a reload; a tampered merge parent fails integrity", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "x" } });
  s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "b.txt": "y" } });
  const c = merged(s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge" }));
  const reloaded = new Labyrinth(s.opts).forClient("alice", "client-a");
  assert.equal(reloaded.repositories()[0].branches.main, c.id);
  const snapshot = s.storage.load();
  const commit = snapshot[0].repositories[0].commits.find(x => x.id === c.id)!;
  commit.merged = s.base.id; // rewrite the merge parent without rehashing
  const tampered = new MemoryStorage(); tampered.save(snapshot);
  error(() => new Labyrinth({ ...s.opts, storage: tampered }), "integrity");
});

test("pre-merge commit ids are unchanged by the optional merge parent", () => {
  const data = { parent: null, tree: { "a.txt": "h" }, author: "alice", message: "m", at: "2026-12-02T09:00:00.000Z" };
  assert.equal(commitHash(data), commitHash({ ...data, merged: undefined }));
  assert.notEqual(commitHash(data), commitHash({ ...data, merged: "x" }));
});

test("HTTP merge command uses the live CID session and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "merge-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  send({ action: "branch", repo: repo.id, name: "feature", from: base.id });
  const main = send({ action: "commit", repo: repo.id, expectedHead: base.id, message: "m", changes: { "m.txt": "m" } }) as { id: string };
  send({ action: "commit", repo: repo.id, branch: "feature", expectedHead: base.id, message: "f", changes: { "f.txt": "f" } });
  const r = send({ action: "merge", repo: repo.id, source: "feature", target: "main", expectedHead: main.id }) as MergeResult;
  assert.equal(r.status, "merged");
  if (r.status === "merged") assert.equal(r.commit.message, "Merge feature into main");
  assert.throws(() => send({ action: "merge", repo: repo.id, source: "feature", target: "main", expectedHead: main.id, cid: "someone" }));
});
