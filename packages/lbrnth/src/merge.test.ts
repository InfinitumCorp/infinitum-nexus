import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions, MergeResult } from "./index.ts";
import { commitHash } from "./integrity.ts";
import { labyrinthCommand } from "./http.ts";
import { authenticatedSetup } from "./test-setup.ts";
import { crc32 } from "node:zlib";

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

test("conflicts resolve on a retry: keep a side, new content, binary content, or delete", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "a-main", "b.txt": "b-main", "c.bin": Uint8Array.of(1) } });
  const f = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "a.txt": "a-feat", "b.txt": null, "c.bin": Uint8Array.of(2), "d.txt": "d" } });
  const first = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge" });
  assert.deepEqual(first, { status: "conflict", conflicts: ["a.txt", "b.txt", "c.bin"], base: s.base.id });
  // Leaving one conflict unresolved still conflicts and writes nothing.
  const partial = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge", resolutions: { "a.txt": { take: "source" } } });
  assert.deepEqual(partial, { status: "conflict", conflicts: ["b.txt", "c.bin"], base: s.base.id });
  assert.equal(head(s, "main"), m.id);
  const r = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge", resolutions: { "a.txt": "a-both", "b.txt": { take: "target" }, "c.bin": Uint8Array.of(7, 0) } });
  assert.equal(r.status, "merged");
  if (r.status !== "merged") return;
  assert.deepEqual(r.resolved, ["a.txt", "b.txt", "c.bin"]);
  assert.equal(r.commit.merged, f.id); assert.equal(r.commit.id, commitHash(r.commit));
  assert.equal(text(s, r.commit.id, "a.txt"), "a-both");
  assert.equal(text(s, r.commit.id, "b.txt"), "b-main");
  assert.deepEqual([...s.sdk.readFile(s.repo.id, r.commit.id, "c.bin")], [7, 0]);
  assert.equal(text(s, r.commit.id, "d.txt"), "d");
  // Survives a reload with integrity intact.
  assert.equal(new Labyrinth(s.opts).forClient("alice", "client-a").repositories()[0].branches.main, r.commit.id);
});

test("a resolution can delete a path or take the side that deleted it", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "a-main", "b.txt": "b-main" } });
  s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "a.txt": "a-feat", "b.txt": null } });
  const r = s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge", resolutions: { "a.txt": null, "b.txt": { take: "source" } } });
  assert.equal(r.status, "merged");
  if (r.status === "merged") assert.deepEqual(Object.keys(r.commit.tree).sort(), ["c.bin"]);
});

test("resolutions are refused for paths that do not conflict and when no merge commit is made", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "a-main" } });
  s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "a.txt": "a-feat", "b.txt": "b1" } });
  error(() => s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "m", resolutions: { "a.txt": "x", "b.txt": "y" } }), "invalid");
  error(() => s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "m", resolutions: { "a.txt": { take: "both" } as never } }), "invalid");
  error(() => s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "m", resolutions: { "../a.txt": "x" } }), "invalid");
  assert.equal(head(s, "main"), m.id);
  // Fast-forward and up-to-date merges take no resolutions.
  s.sdk.createBranch(s.repo.id, "ff", s.base.id);
  error(() => s.sdk.merge(s.repo.id, { source: "main", target: "ff", expectedHead: s.base.id, message: "m", resolutions: { "a.txt": "x" } }), "invalid");
  error(() => s.sdk.merge(s.repo.id, { source: "ff", target: "main", expectedHead: m.id, message: "m", resolutions: { "a.txt": "x" } }), "invalid");
});

test("HTTP merge accepts resolutions as text, encoded content, take or null", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "merge-resolve" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a", "b.bin": "b", "c.txt": "c" } }) as { id: string };
  send({ action: "branch", repo: repo.id, name: "feature", from: base.id });
  const main = send({ action: "commit", repo: repo.id, expectedHead: base.id, message: "m", changes: { "a.txt": "am", "b.bin": "bm", "c.txt": "cm" } }) as { id: string };
  send({ action: "commit", repo: repo.id, branch: "feature", expectedHead: base.id, message: "f", changes: { "a.txt": "af", "b.bin": "bf", "c.txt": "cf" } });
  const first = send({ action: "merge", repo: repo.id, source: "feature", target: "main", expectedHead: main.id }) as MergeResult;
  // HTTP merges are whole-tree: conflicts and resolutions use full repository paths.
  assert.deepEqual(first, { status: "conflict", conflicts: ["products/veil/a.txt", "products/veil/b.bin", "products/veil/c.txt"], base: base.id });
  assert.throws(() => send({ action: "merge", repo: repo.id, source: "feature", target: "main", expectedHead: main.id, resolutions: ["a.txt"] }));
  assert.throws(() => send({ action: "merge", repo: repo.id, source: "feature", target: "main", expectedHead: main.id, resolutions: { "products/veil/a.txt": { take: "source", extra: 1 } } }));
  const r = send({ action: "merge", repo: repo.id, source: "feature", target: "main", expectedHead: main.id,
    resolutions: { "products/veil/a.txt": "a-both", "products/veil/b.bin": { content: Buffer.from([1, 2, 3]).toString("base64"), encoding: "base64" }, "products/veil/c.txt": { take: "target" } } }) as MergeResult;
  assert.equal(r.status, "merged");
  if (r.status === "merged") assert.deepEqual(r.resolved, ["products/veil/a.txt", "products/veil/b.bin", "products/veil/c.txt"]);
});

test("HTTP rename-branch uses the CID session, guards the head and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "rename-branch-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  send({ action: "branch", repo: repo.id, name: "feature", from: base.id });
  assert.throws(() => send({ action: "rename-branch", repo: repo.id, name: "feature", to: "next", expectedHead: "stale" }));
  assert.throws(() => send({ action: "rename-branch", repo: repo.id, name: "main", to: "trunk", expectedHead: base.id }));
  assert.throws(() => send({ action: "rename-branch", repo: repo.id, name: "feature", to: "next", expectedHead: base.id, cid: "someone" }));
  assert.throws(() => send({ action: "rename-branch", repo: repo.id, name: "feature", expectedHead: base.id }));
  send({ action: "rename-branch", repo: repo.id, name: "feature", to: "next", expectedHead: base.id });
  assert.throws(() => send({ action: "rename-branch", repo: repo.id, name: "feature", to: "again", expectedHead: base.id }));
  assert.deepEqual(Object.keys((send({ action: "list" }) as { branches: object }[]).find((r: any) => r.id === repo.id)!.branches).sort(), ["main", "next"]);
});

test("HTTP delete-branch uses the CID session, guards the head and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "delete-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  send({ action: "branch", repo: repo.id, name: "feature", from: base.id });
  assert.throws(() => send({ action: "delete-branch", repo: repo.id, name: "feature", expectedHead: "stale" }));
  assert.throws(() => send({ action: "delete-branch", repo: repo.id, name: "main", expectedHead: base.id }));
  assert.throws(() => send({ action: "delete-branch", repo: repo.id, name: "feature", expectedHead: base.id, cid: "someone" }));
  send({ action: "delete-branch", repo: repo.id, name: "feature", expectedHead: base.id });
  assert.throws(() => send({ action: "delete-branch", repo: repo.id, name: "feature", expectedHead: base.id }));
});

test("HTTP protect-branch needs a boolean and blocks direct commits", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "protect-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  assert.throws(() => send({ action: "protect-branch", repo: repo.id, name: "main", protect: "yes" }));
  assert.throws(() => send({ action: "protect-branch", repo: repo.id, name: "main", protect: true, cid: "x" }));
  send({ action: "protect-branch", repo: repo.id, name: "main", protect: true });
  assert.throws(() => send({ action: "commit", repo: repo.id, expectedHead: base.id, message: "direct", changes: { "b.txt": "b" } }));
  send({ action: "protect-branch", repo: repo.id, name: "main", protect: false });
  send({ action: "commit", repo: repo.id, expectedHead: base.id, message: "ok", changes: { "b.txt": "b" } });
});

test("search finds literal text case-insensitively, skips binary files and bounds results", () => {
  const s = setup();
  const c = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "s", changes: { "src/a.ts": "one\nHello World\r\nthree HELLO", "big.txt": "x".repeat(1024 * 1024 + 1), "bin.dat": Uint8Array.of(0x68, 0x65, 0x6c, 0x6c, 0x6f, 0), "bad.txt": Uint8Array.of(0xff, 0xfe, 0x68) }});
  const r = s.sdk.search(s.repo.id, c.id, "hello");
  assert.deepEqual(r.matches, [{ path: "src/a.ts", line: 2, text: "Hello World" }, { path: "src/a.ts", line: 3, text: "three HELLO" }]);
  assert.equal(r.truncated, false);
  assert.equal(r.skipped, 4); // big.txt, bin.dat, bad.txt, c.bin
  assert.equal(s.sdk.search(s.repo.id, c.id, "hello", 1).truncated, true);
  assert.deepEqual(s.sdk.search(s.repo.id, c.id, "nothing-here").matches, []);
  // regex characters are literal
  assert.deepEqual(s.sdk.search(s.repo.id, c.id, ".*").matches, []);
  error(() => s.sdk.search(s.repo.id, c.id, ""), "invalid");
  error(() => s.sdk.search(s.repo.id, c.id, "a\nb"), "invalid");
  error(() => s.sdk.search(s.repo.id, c.id, "x".repeat(201)), "invalid");
  error(() => s.sdk.search(s.repo.id, c.id, "a", 0), "invalid");
  error(() => s.sdk.search(s.repo.id, "0".repeat(64), "a"), "not_found");
});

test("HTTP search needs a session, a text query and a numeric limit, and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "search-http" }) as { id: string };
  const c = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "needle in a haystack" } }) as { id: string };
  const r = send({ action: "search", repo: repo.id, commit: c.id, query: "NEEDLE" }) as { matches: { path: string; line: number }[] };
  assert.deepEqual(r.matches.map(m => [m.path, m.line]), [["products/veil/a.txt", 1]]);
  assert.throws(() => send({ action: "search", repo: repo.id, commit: c.id, query: "needle", limit: "5" }));
  assert.throws(() => send({ action: "search", repo: repo.id, commit: c.id, query: "needle", cid: "someone" }));
  assert.throws(() => send({ action: "search", repo: repo.id, commit: c.id }));
});

test("revert undoes one commit with a new commit and keeps history", () => {
  const s = setup();
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "change a, add d, delete b", changes: { "a.txt": "a1", "d.txt": "d1", "b.txt": null } });
  const c2 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c1.id, message: "later", changes: { "e.txt": "e1" } });
  const r = s.sdk.revert(s.repo.id, { branch: "main", commit: c1.id, expectedHead: c2.id });
  assert.equal(r.status, "reverted");
  if (r.status !== "reverted") return;
  assert.equal(r.commit.parent, c2.id); assert.equal(r.commit.merged, undefined);
  assert.equal(r.commit.message, 'Revert "change a, add d, delete b"');
  assert.equal(r.commit.id, commitHash(r.commit));
  assert.deepEqual(Object.keys(r.commit.tree).sort(), ["a.txt", "b.txt", "c.bin", "e.txt"]);
  assert.equal(text(s, r.commit.id, "a.txt"), "a0"); assert.equal(text(s, r.commit.id, "b.txt"), "b0"); assert.equal(text(s, r.commit.id, "e.txt"), "e1");
  assert.deepEqual(s.sdk.history(s.repo.id, "main").map(x => x.id), [r.commit.id, c2.id, c1.id, s.base.id]);
});

test("revert combines non-overlapping text edits made since and reports overlaps as conflicts", () => {
  const s = setup();
  const base = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "lines", changes: { "t.txt": "1\n2\n3\n4\n5\n" } });
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: base.id, message: "edit line 1", changes: { "t.txt": "one\n2\n3\n4\n5\n" } });
  const c2 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c1.id, message: "edit line 5", changes: { "t.txt": "one\n2\n3\n4\nfive\n" } });
  const r = s.sdk.revert(s.repo.id, { branch: "main", commit: c1.id, expectedHead: c2.id, message: "Undo line 1" });
  assert.equal(r.status, "reverted");
  if (r.status !== "reverted") return;
  assert.deepEqual(r.textMerged, ["t.txt"]);
  assert.equal(text(s, r.commit.id, "t.txt"), "1\n2\n3\n4\nfive\n");
  const c3 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: r.commit.id, message: "edit line 1 again", changes: { "t.txt": "uno\n2\n3\n4\nfive\n" } });
  const c4 = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "a.txt": "af" } });
  const again = s.sdk.revert(s.repo.id, { branch: "main", commit: c1.id, expectedHead: c3.id });
  assert.deepEqual(again, { status: "conflict", conflicts: ["t.txt"] });
  assert.equal(head(s, "main"), c3.id);
  void c4;
});

test("revert refuses merge commits, foreign versions, stale heads, protected branches and no-ops", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "am" } });
  const f = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "b.txt": "bf" } });
  const mc = merged(s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "Merge feature" }));
  error(() => s.sdk.revert(s.repo.id, { branch: "main", commit: mc.id, expectedHead: mc.id }), "invalid");
  error(() => s.sdk.revert(s.repo.id, { branch: "feature", commit: m.id, expectedHead: f.id }), "invalid");
  error(() => s.sdk.revert(s.repo.id, { branch: "main", commit: m.id, expectedHead: m.id }), "conflict");
  error(() => s.sdk.revert(s.repo.id, { branch: "main", commit: "nope", expectedHead: mc.id }), "not_found");
  error(() => s.sdk.revert(s.repo.id, { branch: "ghost", commit: m.id, expectedHead: mc.id }), "not_found");
  error(() => s.sdk.revert(s.repo.id, { branch: "main", commit: m.id, expectedHead: mc.id, message: "  " }), "invalid");
  const r = s.sdk.revert(s.repo.id, { branch: "main", commit: m.id, expectedHead: mc.id });
  assert.equal(r.status, "reverted");
  if (r.status !== "reverted") return;
  error(() => s.sdk.revert(s.repo.id, { branch: "main", commit: m.id, expectedHead: r.commit.id }), "invalid");
  s.sdk.setBranchProtection(s.repo.id, "main", true);
  error(() => s.sdk.revert(s.repo.id, { branch: "main", commit: f.id, expectedHead: r.commit.id }), "forbidden");
});

test("revert can undo the first commit of a branch and needs write access", () => {
  const s = setup();
  const root = s.sdk.createBranch(s.repo.id, "empty", null);
  void root;
  const first = s.sdk.commit(s.repo.id, { branch: "empty", expectedHead: null, message: "first", changes: { "x.txt": "x" } });
  const second = s.sdk.commit(s.repo.id, { branch: "empty", expectedHead: first.id, message: "second", changes: { "y.txt": "y" } });
  const r = s.sdk.revert(s.repo.id, { branch: "empty", commit: first.id, expectedHead: second.id });
  assert.equal(r.status, "reverted");
  if (r.status === "reverted") assert.deepEqual(Object.keys(r.commit.tree), ["y.txt"]);
  const readonly = new Labyrinth({ ...s.opts, can: (_c, _p, scope) => scope === "repo:read" });
  assert.throws(() => readonly.revert("alice", "client-a", s.repo.id, { branch: "main", commit: s.base.id, expectedHead: s.base.id }), (e: unknown) => e instanceof LabyrinthError);
});

test("HTTP revert uses the CID session, guards the head and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "revert-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  const c1 = send({ action: "commit", repo: repo.id, expectedHead: base.id, message: "edit", changes: { "a.txt": "b" } }) as { id: string };
  assert.throws(() => send({ action: "revert", repo: repo.id, branch: "main", commit: c1.id, expectedHead: base.id }));
  assert.throws(() => send({ action: "revert", repo: repo.id, branch: "main", commit: c1.id, expectedHead: c1.id, cid: "someone" }));
  assert.throws(() => send({ action: "revert", repo: repo.id, branch: "main", commit: 5, expectedHead: c1.id }));
  const r = send({ action: "revert", repo: repo.id, branch: "main", commit: c1.id, expectedHead: c1.id }) as { status: string; commit: { tree: Record<string, string>; message: string } };
  assert.equal(r.status, "reverted"); assert.equal(r.commit.message, 'Revert "edit"');
});

test("cherry-pick copies one commit from another branch as a new commit", () => {
  const s = setup();
  const f1 = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "add d, change a, delete b", changes: { "d.txt": "d1", "a.txt": "a1", "b.txt": null } });
  const f2 = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: f1.id, message: "second", changes: { "e.txt": "e1" } });
  const r = s.sdk.cherryPick(s.repo.id, { branch: "main", commit: f1.id, expectedHead: s.base.id });
  assert.equal(r.status, "picked");
  if (r.status !== "picked") return;
  assert.equal(r.commit.parent, s.base.id); assert.equal(r.commit.merged, undefined);
  assert.equal(r.commit.message, "add d, change a, delete b");
  assert.equal(r.commit.id, commitHash(r.commit));
  assert.deepEqual(Object.keys(r.commit.tree).sort(), ["a.txt", "c.bin", "d.txt"]);
  assert.equal(text(s, r.commit.id, "a.txt"), "a1");
  assert.equal(head(s, "main"), r.commit.id); assert.equal(head(s, "feature"), f2.id);
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "main", commit: f1.id, expectedHead: r.commit.id }), "invalid" /* nothing new */);
});

test("cherry-pick combines non-overlapping text edits and reports overlaps as conflicts", () => {
  const s = setup();
  const base = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "lines", changes: { "t.txt": "1\n2\n3\n4\n5\n" } });
  s.sdk.createBranch(s.repo.id, "topic", base.id);
  const t1 = s.sdk.commit(s.repo.id, { branch: "topic", expectedHead: base.id, message: "edit line 1", changes: { "t.txt": "one\n2\n3\n4\n5\n" } });
  const m1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: base.id, message: "edit line 5", changes: { "t.txt": "1\n2\n3\n4\nfive\n" } });
  const r = s.sdk.cherryPick(s.repo.id, { branch: "main", commit: t1.id, expectedHead: m1.id, message: "Pick line 1" });
  assert.equal(r.status, "picked");
  if (r.status !== "picked") return;
  assert.deepEqual(r.textMerged, ["t.txt"]);
  assert.equal(text(s, r.commit.id, "t.txt"), "one\n2\n3\n4\nfive\n");
  s.sdk.createBranch(s.repo.id, "other", base.id);
  const o1 = s.sdk.commit(s.repo.id, { branch: "other", expectedHead: base.id, message: "line 1 differently", changes: { "t.txt": "uno\n2\n3\n4\n5\n" } });
  const o = s.sdk.cherryPick(s.repo.id, { branch: "main", commit: o1.id, expectedHead: r.commit.id });
  assert.deepEqual(o, { status: "conflict", conflicts: ["t.txt"] });
  assert.equal(head(s, "main"), r.commit.id);
});

test("cherry-pick refuses merge commits, commits already on the branch, stale heads, protected branches and bad input", () => {
  const s = setup();
  const m = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m", changes: { "a.txt": "am" } });
  const f = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: s.base.id, message: "f", changes: { "b.txt": "bf" } });
  const mc = merged(s.sdk.merge(s.repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge" }));
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "main", commit: mc.id, expectedHead: mc.id }), "invalid");
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "main", commit: f.id, expectedHead: mc.id }), "invalid");
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "main", commit: f.id, expectedHead: m.id }), "conflict");
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "ghost", commit: f.id, expectedHead: mc.id }), "not_found");
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "main", commit: "nope", expectedHead: mc.id }), "not_found");
  const g = s.sdk.commit(s.repo.id, { branch: "feature", expectedHead: f.id, message: "g", changes: { "g.txt": "g" } });
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "main", commit: g.id, expectedHead: mc.id, message: "  " }), "invalid");
  s.sdk.setBranchProtection(s.repo.id, "main", true);
  error(() => s.sdk.cherryPick(s.repo.id, { branch: "main", commit: g.id, expectedHead: mc.id }), "forbidden");
  const readonly = new Labyrinth({ ...s.opts, can: (_c, _p, scope) => scope === "repo:read" });
  assert.throws(() => readonly.cherryPick("alice", "client-a", s.repo.id, { branch: "main", commit: g.id, expectedHead: mc.id }), (e: unknown) => e instanceof LabyrinthError);
});

test("HTTP cherry-pick uses the CID session, guards the head and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "pick-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  send({ action: "branch", repo: repo.id, name: "topic", from: base.id });
  const c1 = send({ action: "commit", repo: repo.id, branch: "topic", expectedHead: base.id, message: "edit", changes: { "b.txt": "b" } }) as { id: string };
  assert.throws(() => send({ action: "cherry-pick", repo: repo.id, branch: "main", commit: c1.id, expectedHead: "stale" }));
  assert.throws(() => send({ action: "cherry-pick", repo: repo.id, branch: "main", commit: c1.id, expectedHead: base.id, cid: "someone" }));
  assert.throws(() => send({ action: "cherry-pick", repo: repo.id, branch: "main", commit: 5, expectedHead: base.id }));
  const r = send({ action: "cherry-pick", repo: repo.id, branch: "main", commit: c1.id, expectedHead: base.id }) as { status: string; commit: { message: string } };
  assert.equal(r.status, "picked"); assert.equal(r.commit.message, "edit");
});

test("file history lists only the versions that touched a path, with a limit", () => {
  const s = setup();
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "a1", changes: { "a.txt": "a1" } });
  const c2 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c1.id, message: "other", changes: { "x.txt": "x" } });
  const c3 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c2.id, message: "same a", changes: { "a.txt": "a1" } });
  const c4 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c3.id, message: "delete a", changes: { "a.txt": null } });
  const all = s.sdk.fileHistory(s.repo.id, "main", "a.txt");
  assert.deepEqual(all.commits.map(c => c.id), [c4.id, c1.id, s.base.id]); assert.equal(all.truncated, false);
  const one = s.sdk.fileHistory(s.repo.id, "main", "a.txt", 2);
  assert.deepEqual(one.commits.map(c => c.id), [c4.id, c1.id]); assert.equal(one.truncated, true);
  assert.deepEqual(s.sdk.fileHistory(s.repo.id, "main", "nope.txt"), { commits: [], truncated: false });
  error(() => s.sdk.fileHistory(s.repo.id, "ghost", "a.txt"), "not_found");
  error(() => s.sdk.fileHistory(s.repo.id, "main", "a.txt", 0), "invalid");
  error(() => s.sdk.fileHistory(s.repo.id, "main", ""), "invalid");
});

test("HTTP file-history uses the CID session and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "fh-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  const r = send({ action: "file-history", repo: repo.id, branch: "main", path: "products/veil/a.txt" }) as { commits: { id: string }[] };
  assert.deepEqual(r.commits.map(c => c.id), [base.id]);
  assert.throws(() => send({ action: "file-history", repo: repo.id, branch: "main", path: "a.txt", cid: "someone" }));
  assert.throws(() => send({ action: "file-history", repo: repo.id, branch: "main", path: "a.txt", limit: "5" }));
});

test("blame attributes each line to the version that wrote it, across rewrites and deletions", () => {
  const s = setup();
  const lines = (...l: string[]) => l.map(x => `${x}\n`).join("");
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "v1", changes: { "f.txt": lines("one", "two", "three") } });
  const c2 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c1.id, message: "other file", changes: { "x.txt": "x" } });
  const c3 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c2.id, message: "v3", changes: { "f.txt": lines("one", "TWO", "three", "four") } });
  const c4 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c3.id, message: "v4", changes: { "f.txt": lines("zero", "one", "TWO", "four") } });
  const b = s.sdk.blame(s.repo.id, c4.id, "f.txt");
  assert.deepEqual(b.commits.map(c => c.id), [c4.id, c3.id, c1.id]);
  assert.deepEqual(b.lines.map(l => [l.text, b.commits[l.commit].message]), [["zero", "v4"], ["one", "v1"], ["TWO", "v3"], ["four", "v3"]]);
  const old = s.sdk.blame(s.repo.id, c1.id, "f.txt");
  assert.deepEqual(old.lines.map(l => old.commits[l.commit].message), ["v1", "v1", "v1"]);
  error(() => s.sdk.blame(s.repo.id, c4.id, "nope.txt"), "not_found");
  error(() => s.sdk.blame(s.repo.id, c4.id, "c.bin"), "invalid");
  error(() => s.sdk.blame(s.repo.id, "deadbeef", "f.txt"), "not_found");
});

test("blame follows a file that was deleted and recreated, and handles CRLF and missing final newline", () => {
  const s = setup();
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "make", changes: { "g.txt": "a\r\nb" } });
  const c2 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c1.id, message: "gone", changes: { "g.txt": null } });
  const c3 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c2.id, message: "again", changes: { "g.txt": "a\r\nb" } });
  const c4 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c3.id, message: "tail", changes: { "g.txt": "a\r\nb\r\nc" } });
  const b = s.sdk.blame(s.repo.id, c4.id, "g.txt");
  assert.deepEqual(b.lines.map(l => [l.text, b.commits[l.commit].message]), [["a", "again"], ["b", "tail"], ["c", "tail"]]);
});

test("HTTP blame uses the CID session and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "blame-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "x\ny\n" } }) as { id: string };
  const r = send({ action: "blame", repo: repo.id, commit: base.id, path: "products/veil/a.txt" }) as { lines: { text: string }[] };
  assert.deepEqual(r.lines.map(l => l.text), ["x", "y"]);
  assert.throws(() => send({ action: "blame", repo: repo.id, commit: base.id, path: "a.txt", cid: "someone" }));
});

test("rename moves a file or a whole folder in one commit without rewriting content", () => {
  const s = setup();
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "tree", changes: { "src/x.ts": "x", "src/deep/y.ts": "y", "srcs/z.ts": "z" } });
  const file = s.sdk.rename(s.repo.id, { branch: "main", from: "a.txt", to: "docs/a.txt", expectedHead: c1.id });
  assert.equal(file.moved, 1); assert.equal(file.commit.message, "Rename a.txt to docs/a.txt"); assert.equal(file.commit.parent, c1.id);
  assert.equal(file.commit.tree["docs/a.txt"], c1.tree["a.txt"]); assert.equal("a.txt" in file.commit.tree, false);
  assert.equal(head(s, "main"), file.commit.id);
  const folder = s.sdk.rename(s.repo.id, { branch: "main", from: "src", to: "lib", expectedHead: file.commit.id, message: "move src" });
  assert.equal(folder.moved, 2); assert.equal(folder.commit.message, "move src");
  assert.deepEqual(Object.keys(folder.commit.tree).sort(), ["b.txt", "c.bin", "docs/a.txt", "lib/deep/y.ts", "lib/x.ts", "srcs/z.ts"]);
  assert.equal(text(s, folder.commit.id, "lib/deep/y.ts"), "y");
  assert.equal(s.sdk.diff(s.repo.id, file.commit.id, folder.commit.id).filter(d => d.kind === "modified").length, 0);
});

test("rename refuses a missing source, an existing destination, a folder into itself and a stale head", () => {
  const s = setup();
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "tree", changes: { "d/one.txt": "1", "d/two.txt": "2", "e": "file" } });
  const r = (from: string, to: string, expectedHead: string | null = c1.id, branch = "main") => () => s.sdk.rename(s.repo.id, { branch, from, to, expectedHead });
  error(r("nope.txt", "x.txt"), "not_found");
  error(r("a.txt", "b.txt"), "conflict");
  error(r("a.txt", "d"), "conflict");         // `d` is already a folder
  error(r("d", "e"), "conflict");          // `e` is a file, so e/one.txt cannot exist
  error(r("a.txt", "e/inner.txt"), "conflict");
  error(r("d", "d/inner"), "invalid");
  error(r("a.txt", "a.txt"), "invalid");
  error(r("a.txt", "../x"), "invalid");
  error(r("a.txt", "x.txt", s.base.id), "conflict");
  error(r("a.txt", "x.txt", c1.id, "ghost"), "not_found");
  assert.equal(head(s, "main"), c1.id);
  s.sdk.setBranchProtection(s.repo.id, "main", true);
  error(r("a.txt", "x.txt"), "forbidden");
  assert.throws(() => s.sdk.rename(s.repo.id, { branch: "main", from: "a.txt", to: "x.txt", expectedHead: c1.id, message: " " }));
});

test("rename needs write access: readers are refused", () => {
  const s = setup();
  s.lab.setMember("alice", "client-a", "bob", "reader");
  const bob = s.lab.forClient("bob", "client-a");
  error(() => bob.rename(s.repo.id, { branch: "main", from: "a.txt", to: "x.txt", expectedHead: s.base.id }), "forbidden");
});

test("HTTP rename is confined to the product folder and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "rename-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  const r = send({ action: "rename", repo: repo.id, from: "a.txt", to: "sub/b.txt", expectedHead: base.id }) as { moved: number; commit: { id: string; tree: Record<string, string> } };
  assert.equal(r.moved, 1); assert.deepEqual(Object.keys(r.commit.tree), ["products/veil/sub/b.txt"]);
  assert.throws(() => send({ action: "rename", repo: repo.id, from: "sub/b.txt", to: "c.txt", expectedHead: r.commit.id, cid: "someone" }));
  assert.throws(() => send({ action: "rename", repo: repo.id, from: "sub/b.txt", to: "", expectedHead: base.id }));
});

test("restore brings a file or folder back to an earlier version in a new commit, removing paths that version lacked", () => {
  const s = setup();
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "v1", changes: { "src/x.ts": "x1", "src/y.ts": "y1" } });
  const c2 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c1.id, message: "v2", changes: { "src/x.ts": "x2", "src/z.ts": "z2", "src/y.ts": null, "a.txt": "changed" } });
  const one = s.sdk.restore(s.repo.id, { branch: "main", commit: c1.id, path: "src/x.ts", expectedHead: c2.id });
  assert.deepEqual([one.restored, one.removed], [1, 0]); assert.equal(one.commit.parent, c2.id);
  assert.equal(one.commit.message, `Restore src/x.ts from ${c1.id.slice(0, 8)}`); assert.equal(one.commit.tree["src/x.ts"], c1.tree["src/x.ts"]);
  assert.equal(one.commit.tree["a.txt"], c2.tree["a.txt"]); assert.equal(head(s, "main"), one.commit.id);
  const folder = s.sdk.restore(s.repo.id, { branch: "main", commit: c1.id, path: "src", expectedHead: one.commit.id, message: "undo src" });
  assert.deepEqual([folder.restored, folder.removed], [1, 1]); assert.equal(folder.commit.message, "undo src");
  assert.deepEqual(Object.keys(folder.commit.tree).filter(p => p.startsWith("src/")).sort(), ["src/x.ts", "src/y.ts"]);
  assert.equal(text(s, folder.commit.id, "src/y.ts"), "y1"); assert.equal(text(s, folder.commit.id, "a.txt"), "changed");
  assert.equal(s.sdk.history(s.repo.id, "main", 1)[0].id, folder.commit.id);
});

test("restore refuses no-ops, unknown paths and commits, stale heads, protected branches and readers", () => {
  const s = setup();
  const c1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "v1", changes: { "d/one.txt": "1", "e": "file" } });
  const c2 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: c1.id, message: "v2", changes: { "d/one.txt": "11" } });
  const r = (path: string, commit = c1.id, expectedHead: string | null = c2.id, branch = "main") => () => s.sdk.restore(s.repo.id, { branch, commit, path, expectedHead });
  error(r("e"), "invalid"); error(r("nope"), "not_found"); error(r("d", "0".repeat(64)), "not_found");
  error(r("d/one.txt", c1.id, c1.id), "conflict"); error(r("d/one.txt", c1.id, c2.id, "ghost"), "not_found");
  assert.throws(() => s.sdk.restore(s.repo.id, { branch: "main", commit: c1.id, path: "d/one.txt", expectedHead: c2.id, message: " " }));
  s.lab.setBranchProtection("alice", "client-a", s.repo.id, "main", true);
  error(r("d/one.txt"), "forbidden");
  s.lab.setMember("alice", "client-a", "bob", "reader");
  error(() => s.lab.forClient("bob", "client-a").restore(s.repo.id, { branch: "main", commit: c1.id, path: "d/one.txt", expectedHead: c2.id }), "forbidden");
});

test("HTTP restore is confined to the product folder and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "restore-http" }) as { id: string };
  const c1 = send({ action: "commit", repo: repo.id, expectedHead: null, message: "one", changes: { "a.txt": "1" } }) as { id: string };
  const c2 = send({ action: "commit", repo: repo.id, expectedHead: c1.id, message: "two", changes: { "a.txt": "2" } }) as { id: string };
  const r = send({ action: "restore", repo: repo.id, commit: c1.id, path: "a.txt", expectedHead: c2.id }) as { restored: number; commit: { id: string; tree: Record<string, string> } };
  assert.equal(r.restored, 1); assert.deepEqual(Object.keys(r.commit.tree), ["products/veil/a.txt"]);
  assert.throws(() => send({ action: "restore", repo: repo.id, commit: c1.id, path: "a.txt", expectedHead: r.commit.id, cid: "someone" }));
  assert.throws(() => send({ action: "restore", repo: repo.id, commit: c1.id, path: "", expectedHead: r.commit.id }));
});

test("compare counts the versions each branch has that the other lacks", () => {
  const s = setup();
  s.sdk.createBranch(s.repo.id, "topic", s.base.id);
  const m1 = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "m1", changes: { "m.txt": "m" } });
  const t1 = s.sdk.commit(s.repo.id, { branch: "topic", expectedHead: s.base.id, message: "t1", changes: { "t.txt": "t" } });
  const t2 = s.sdk.commit(s.repo.id, { branch: "topic", expectedHead: t1.id, message: "t2", changes: { "t.txt": "t2" } });
  const r = s.sdk.compare(s.repo.id, "main", "topic");
  assert.deepEqual(r.ahead.map(c => c.id), [t2.id, t1.id]);
  assert.equal(r.aheadTotal, 2); assert.equal(r.behind, 1); assert.equal(r.truncated, false);
  assert.equal(r.mergeBase, s.base.id); assert.equal(r.base, m1.id); assert.equal(r.head, t2.id);
  const same = s.sdk.compare(s.repo.id, "main", "main");
  assert.deepEqual([same.aheadTotal, same.behind, same.mergeBase], [0, 0, m1.id]);
  s.sdk.merge(s.repo.id, { source: "topic", target: "main", expectedHead: m1.id, message: "merge" });
  const after = s.sdk.compare(s.repo.id, "main", "topic");
  assert.deepEqual([after.aheadTotal, after.behind], [0, 2]);
  error(() => s.sdk.compare(s.repo.id, "main", "ghost"), "not_found");
  error(() => s.sdk.compare(s.repo.id, "bad name!", "topic"), "invalid");
});

test("HTTP compare uses the CID session and refuses identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "cmp-http" }) as { id: string };
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a" } }) as { id: string };
  send({ action: "branch", repo: repo.id, name: "topic", from: base.id });
  send({ action: "commit", repo: repo.id, branch: "topic", expectedHead: base.id, message: "t", changes: { "b.txt": "b" } });
  const r = send({ action: "compare", repo: repo.id, base: "main", head: "topic" }) as { aheadTotal: number; behind: number };
  assert.deepEqual([r.aheadTotal, r.behind], [1, 0]);
  assert.throws(() => send({ action: "compare", repo: repo.id, base: "main", head: "topic", cid: "someone" }));
  assert.throws(() => send({ action: "compare", repo: repo.id, base: "main" }));
});

test("renaming a repository needs the admin scope and a free valid name; versions and tags stay", () => {
  const s = setup();
  s.sdk.createTag(s.repo.id, "keep", s.base.id);
  s.lab.createRepository("alice", "client-a", "other");
  error(() => s.sdk.renameRepository(s.repo.id, "other"), "conflict");
  error(() => s.sdk.renameRepository(s.repo.id, "code"), "invalid");
  error(() => s.sdk.renameRepository(s.repo.id, "__proto__"), "invalid");
  error(() => s.sdk.renameRepository("missing", "x"), "not_found");
  const renamed = s.sdk.renameRepository(s.repo.id, "code-v2");
  assert.equal(renamed.name, "code-v2"); assert.equal(renamed.id, s.repo.id);
  const found = s.sdk.repositories().find(r => r.id === s.repo.id)!;
  assert.equal(found.name, "code-v2"); assert.equal(found.tags.keep, s.base.id);
  assert.equal(s.sdk.history(s.repo.id)[0].id, s.base.id);
  const readerOnly = new Labyrinth({ ...s.opts, can: (_cid, _p, scope) => scope === "repo:read" });
  error(() => readerOnly.renameRepository("alice", "client-a", s.repo.id, "nope"), "forbidden");
});

test("deleting a repository needs the exact name, removes all of it and keeps an audit entry", () => {
  const s = setup();
  error(() => s.sdk.deleteRepository(s.repo.id, "Code"), "conflict");
  error(() => s.sdk.deleteRepository(s.repo.id, ""), "conflict");
  error(() => s.sdk.deleteRepository("missing", "code"), "not_found");
  assert.equal(s.sdk.repositories().length, 1);
  s.sdk.deleteRepository(s.repo.id, "code");
  assert.deepEqual(s.sdk.repositories(), []);
  error(() => s.sdk.history(s.repo.id), "not_found");
  error(() => s.sdk.deleteRepository(s.repo.id, "code"), "not_found");
  assert.equal(s.lab.audit("alice", "client-a").some(e => e.action === "repository.delete" && e.repoId === s.repo.id), true);
  assert.deepEqual(s.storage.load()[0].repositories, []);
  s.sdk.createRepository("code");
  assert.equal(s.sdk.repositories()[0].branches.main, null);
  const readerOnly = new Labyrinth({ ...s.opts, can: (_cid, _p, scope) => scope === "repo:read" });
  error(() => readerOnly.deleteRepository("alice", "client-a", s.sdk.repositories()[0].id, "code"), "forbidden");
});

test("HTTP rename-repository and delete-repository use the CID session, need the name and refuse identity claims", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "repo-http" }) as { id: string };
  assert.throws(() => send({ action: "rename-repository", repo: repo.id, name: "renamed", cid: "someone" }));
  assert.throws(() => send({ action: "rename-repository", repo: repo.id }));
  assert.equal((send({ action: "rename-repository", repo: repo.id, name: "renamed" }) as { name: string }).name, "renamed");
  assert.throws(() => send({ action: "delete-repository", repo: repo.id, name: "repo-http" }));
  assert.throws(() => send({ action: "delete-repository", repo: repo.id, name: "renamed", org: "x" }));
  assert.throws(() => send({ action: "delete-repository", repo: repo.id }));
  send({ action: "delete-repository", repo: repo.id, name: "renamed" });
  assert.equal((send({ action: "list" }) as { id: string }[]).some(r => r.id === repo.id), false);
});

/** Read a stored ZIP back through its central directory, checking each CRC-32 and size. */
function unzip(zip: Uint8Array): Record<string, Buffer> {
  const b = Buffer.from(zip); const out: Record<string, Buffer> = {};
  const end = b.length - 22; assert.equal(b.readUInt32LE(end), 0x06054b50);
  const count = b.readUInt16LE(end + 10); let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(b.readUInt32LE(at), 0x02014b50);
    const crc = b.readUInt32LE(at + 16), size = b.readUInt32LE(at + 24), nameLen = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42);
    const name = b.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    assert.equal(b.readUInt32LE(local), 0x04034b50); assert.equal(b.readUInt16LE(local + 8), 0, "stored");
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = b.subarray(start, start + size); assert.equal(crc32(data), crc); out[name] = data;
    at += 46 + nameLen;
  }
  return out;
}

test("archive packs the files under one folder of a version into a deterministic stored ZIP", () => {
  const s = setup();
  const c = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: s.base.id, message: "files", changes: { "products/veil/a.txt": "alpha", "products/veil/dir/z.bin": Uint8Array.of(0, 255, 7), "products/other/x.txt": "x", "products/veil/empty.txt": "" } });
  const r = s.sdk.archive(s.repo.id, c.id, "products/veil");
  assert.equal(r.files, 3); assert.equal(r.bytes, 8);
  const files = unzip(r.zip);
  assert.deepEqual(Object.keys(files), ["a.txt", "dir/z.bin", "empty.txt"]);
  assert.equal(files["a.txt"].toString(), "alpha"); assert.deepEqual([...files["dir/z.bin"]], [0, 255, 7]); assert.equal(files["empty.txt"].length, 0);
  assert.deepEqual(Buffer.from(s.sdk.archive(s.repo.id, c.id, "products/veil").zip), Buffer.from(r.zip));
  error(() => s.sdk.archive(s.repo.id, c.id, "products/nothing"), "not_found");
  error(() => s.sdk.archive(s.repo.id, c.id, "products/ve"), "not_found");
  error(() => s.sdk.archive(s.repo.id, "deadbeef", "products/veil"), "not_found");
  error(() => s.sdk.archive(s.repo.id, c.id, "../x"), "invalid");
});

test("archive refuses a folder over the size limit", () => {
  const s = setup();
  const big = Buffer.alloc(1024 * 1024, 1);
  let parent = s.base.id;
  for (let i = 0; i < 17; i++) parent = s.sdk.commit(s.repo.id, { branch: "main", expectedHead: parent, message: `b${i}`, changes: { [`p/f${i}.bin`]: Buffer.concat([big, Buffer.from([i])]) } }).id;
  error(() => s.sdk.archive(s.repo.id, parent, "p"), "capacity");
});

test("archive over HTTP needs repo:read, stays inside the product, and returns base64 ZIP bytes", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body });
  const repo = send({ action: "create", name: "zip" }) as { id: string };
  const c = send({ action: "save", repo: repo.id, path: "a.txt", content: "zipped", expectedHead: null }) as { id: string };
  const r = send({ action: "archive", repo: repo.id, commit: c.id, folder: "products/veil" }) as { files: number; bytes: number; content: string; encoding: string };
  assert.deepEqual({ files: r.files, bytes: r.bytes, encoding: r.encoding }, { files: 1, bytes: 6, encoding: "base64" });
  assert.equal(unzip(Buffer.from(r.content, "base64"))["a.txt"].toString(), "zipped");
  assert.throws(() => send({ action: "archive", repo: repo.id, commit: c.id, folder: "products/veil", cid: "someone" }));
  assert.throws(() => send({ action: "archive", repo: repo.id, commit: c.id }));
});
