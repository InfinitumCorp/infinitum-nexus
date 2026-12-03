import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { RELEASE_ASSET_MAX_BYTES, RELEASE_NAME_MAX_CHARS, decodeAssetContent, validAssetName } from "./releases.ts";

const T0 = Date.parse("2026-12-03T06:00:00Z");

function setup() {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(), limits: {},
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date(T0),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  lab.setMember("alice", "client-a", "wendy", "writer");
  lab.setMember("alice", "client-a", "rita", "reader");
  const repo = lab.createRepository("alice", "client-a", "core");
  const commit = lab.commit("alice", "client-a", repo.id, { branch: "main", expectedHead: null, message: "Init", changes: { "app.txt": "v1" } });
  lab.createTag("alice", "client-a", repo.id, "v1.0.0", commit.id);
  return { lab, repo, commit };
}

const b64 = (s: string) => Buffer.from(s).toString("base64");

test("asset names and content are bounded; content must be canonical base64", () => {
  assert.equal(validAssetName("app-1.0.zip"), "app-1.0.zip");
  assert.throws(() => validAssetName("../x"), /Asset names/);
  assert.throws(() => validAssetName("a".repeat(129)), /Asset names/);
  assert.equal(decodeAssetContent(b64("hi"))[0], 104);
  assert.throws(() => decodeAssetContent("not base64!"), /canonical base64/);
  assert.throws(() => decodeAssetContent(""), /canonical base64/);
  assert.throws(() => decodeAssetContent(Buffer.alloc(RELEASE_ASSET_MAX_BYTES + 1).toString("base64")), /at most/);
});

test("a release sits on an existing tag, one per tag, and its text is bounded", () => {
  const { lab, repo } = setup();
  const r = lab.createRelease("alice", "client-a", repo.id, { tag: "v1.0.0", name: "First", body: "Notes", prerelease: false });
  assert.equal(r.tag, "v1.0.0");
  assert.equal(r.assets.length, 0);
  assert.throws(() => lab.createRelease("alice", "client-a", repo.id, { tag: "v1.0.0", name: "Again" }), { code: "conflict" });
  assert.throws(() => lab.createRelease("alice", "client-a", repo.id, { tag: "v9", name: "No tag" }), { code: "not_found" });
  assert.throws(() => lab.createRelease("alice", "client-a", repo.id, { tag: "v1.0.0", name: "x".repeat(RELEASE_NAME_MAX_CHARS + 1) }), { code: "invalid" });
  assert.throws(() => lab.createRelease("alice", "client-a", repo.id, { tag: "v1.0.0", name: "ok", body: "bad\u0007" }), { code: "invalid" });
  const updated = lab.updateRelease("alice", "client-a", repo.id, r.id, { name: "First (fixed)", prerelease: true });
  assert.equal(updated.name, "First (fixed)");
  assert.equal(updated.prerelease, true);
  assert.equal(updated.tag, "v1.0.0", "the tag cannot change");
});

test("only writers change releases; readers list them and download assets", () => {
  const { lab, repo } = setup();
  const r = lab.createRelease("wendy", "client-a", repo.id, { tag: "v1.0.0", name: "by writer" });
  assert.throws(() => lab.createRelease("rita", "client-a", repo.id, { tag: "v1.0.0", name: "reader" }), { code: "forbidden" });
  const a = lab.uploadReleaseAsset("wendy", "client-a", repo.id, r.id, "app.zip", b64("zip-bytes"));
  assert.equal(a.size, 9);
  assert.throws(() => lab.uploadReleaseAsset("rita", "client-a", repo.id, r.id, "x.zip", b64("x")), { code: "forbidden" });
  const listed = lab.releases("rita", "client-a", repo.id);
  assert.equal(listed[0].assets[0].sha256, a.sha256);
  assert.equal(JSON.stringify(listed).includes(b64("zip-bytes")), false, "listings carry no asset bytes");
  const got = lab.releaseAsset("rita", "client-a", repo.id, r.id, a.id);
  assert.equal(Buffer.from(got.content, "base64").toString(), "zip-bytes");
});

test("duplicate asset names are refused and another organization cannot reach the release", () => {
  const { lab, repo } = setup();
  const r = lab.createRelease("alice", "client-a", repo.id, { tag: "v1.0.0", name: "R" });
  lab.uploadReleaseAsset("alice", "client-a", repo.id, r.id, "a.bin", b64("one"));
  assert.throws(() => lab.uploadReleaseAsset("alice", "client-a", repo.id, r.id, "a.bin", b64("two")), { code: "conflict" });
  assert.throws(() => lab.releases("bob", "client-b", repo.id), { code: "not_found" });
  assert.throws(() => lab.uploadReleaseAsset("bob", "client-b", repo.id, r.id, "z.bin", b64("z")), { code: "not_found" });
});

test("deleting a release removes its asset bytes only when nothing else uses them", () => {
  const { lab, repo, commit } = setup();
  const r = lab.createRelease("alice", "client-a", repo.id, { tag: "v1.0.0", name: "R" });
  // "v1" is also the content of app.txt in the tagged commit: the object is shared and must survive the release.
  const shared = lab.uploadReleaseAsset("alice", "client-a", repo.id, r.id, "same.txt", b64("v1"));
  const unique = lab.uploadReleaseAsset("alice", "client-a", repo.id, r.id, "unique.bin", b64("only-in-release"));
  assert.equal(shared.sha256, commit.tree["app.txt"]);
  lab.deleteRelease("alice", "client-a", repo.id, r.id);
  assert.deepEqual(lab.releases("alice", "client-a", repo.id), []);
  assert.throws(() => lab.releaseAsset("alice", "client-a", repo.id, r.id, unique.id), { code: "not_found" });
  assert.equal(Buffer.from(lab.readFile("alice", "client-a", repo.id, commit.id, "app.txt")).toString(), "v1");
});
