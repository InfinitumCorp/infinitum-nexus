import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { checkWikiBody, checkWikiSlug, checkWikiTitle, slugForTitle, trimHistory, WIKI_REVISIONS_MAX } from "./wiki.ts";

function setup() {
  const storage = new MemoryStorage();
  const opts: LabyrinthOptions = {
    storage,
    entitled: () => true,
    can: () => true,
    canProvision: (cid, org) => cid === (org === "client-a" ? "alice" : "bob"),
    clock: () => new Date("2026-12-04T06:00:00Z"),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  lab.setMember("alice", "client-a", "writer-1", "writer");
  lab.setMember("alice", "client-a", "reader-1", "reader");
  const repo = lab.createRepository("alice", "client-a", "docs");
  return { lab, repo, storage };
}
const error = (fn: () => unknown, code: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && e.code === code);

test("slugs are lowercase, single-hyphen and never a path", () => {
  assert.equal(checkWikiSlug("home"), "home");
  assert.equal(checkWikiSlug("release-notes-2"), "release-notes-2");
  for (const bad of ["Home", "../etc", "a/b", "a--b", "-lead", "trail-", "a b", "", "a".repeat(101)]) {
    error(() => checkWikiSlug(bad), "invalid");
  }
});

test("a title becomes a default slug, and a title with no letters is refused", () => {
  assert.equal(slugForTitle("  Getting Started: Ship It! "), "getting-started-ship-it");
  assert.equal(slugForTitle("Café Résumé"), "cafe-resume");
  error(() => slugForTitle("!!!"), "invalid");
});

test("titles and bodies are checked before they are stored", () => {
  assert.equal(checkWikiTitle("  Home  "), "Home");
  error(() => checkWikiTitle("two\nlines"), "invalid");
  error(() => checkWikiTitle("   "), "invalid");
  error(() => checkWikiBody("bad\u0000byte"), "invalid");
  assert.equal(checkWikiBody("ok"), "ok");
});

test("history is capped and keeps the newest revisions", () => {
  const items = Array.from({ length: WIKI_REVISIONS_MAX + 5 }, (_, i) => i + 1);
  const kept = trimHistory(items);
  assert.equal(kept.length, WIKI_REVISIONS_MAX);
  assert.equal(kept.at(-1), WIKI_REVISIONS_MAX + 5);
});

test("a writer creates, edits and reads a page with revisions", () => {
  const { lab, repo } = setup();
  const created = lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Home", body: "# Welcome\n" });
  assert.equal(created.slug, "home");
  assert.equal(created.revision, 1);
  const edited = lab.saveWikiPage("writer-1", "client-a", repo.id, { slug: "home", title: "Home", body: "# Welcome v2\n", expectedRevision: 1 });
  assert.equal(edited.revision, 2);
  assert.equal(edited.history.length, 2);
  assert.equal(edited.history[0].body, "# Welcome\n");
  assert.equal(lab.wikiPage("reader-1", "client-a", repo.id, "home").body, "# Welcome v2\n");
});

test("saving the same title and body adds no revision", () => {
  const { lab, repo } = setup();
  lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Setup", body: "steps" });
  const again = lab.saveWikiPage("writer-1", "client-a", repo.id, { slug: "setup", title: "Setup", body: "steps" });
  assert.equal(again.revision, 1);
  assert.equal(again.history.length, 1);
});

test("a stale expectedRevision is refused, so two editors cannot overwrite each other silently", () => {
  const { lab, repo } = setup();
  lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Plan", body: "v1" });
  lab.saveWikiPage("writer-1", "client-a", repo.id, { slug: "plan", title: "Plan", body: "v2", expectedRevision: 1 });
  error(() => lab.saveWikiPage("writer-1", "client-a", repo.id, { slug: "plan", title: "Plan", body: "stale", expectedRevision: 1 }), "conflict");
  error(() => lab.saveWikiPage("writer-1", "client-a", repo.id, { slug: "fresh", title: "Fresh", body: "x", expectedRevision: 3 }), "conflict");
  assert.equal(lab.wikiPage("reader-1", "client-a", repo.id, "plan").body, "v2");
});

test("readers can read and list pages but cannot write or delete them", () => {
  const { lab, repo } = setup();
  lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Beta", body: "b" });
  lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Alpha", body: "a" });
  const titles = lab.wikiPages("reader-1", "client-a", repo.id).map(p => p.title);
  assert.deepEqual(titles, ["Alpha", "Beta"]);
  assert.equal("history" in lab.wikiPages("reader-1", "client-a", repo.id)[0], false);
  error(() => lab.saveWikiPage("reader-1", "client-a", repo.id, { title: "Mine", body: "x" }), "forbidden");
  error(() => lab.deleteWikiPage("reader-1", "client-a", repo.id, "alpha"), "forbidden");
});

test("deleting a page removes it and its history; a missing page is not found", () => {
  const { lab, repo } = setup();
  lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Temp", body: "t" });
  lab.deleteWikiPage("writer-1", "client-a", repo.id, "temp");
  error(() => lab.wikiPage("reader-1", "client-a", repo.id, "temp"), "not_found");
  error(() => lab.deleteWikiPage("writer-1", "client-a", repo.id, "temp"), "not_found");
});

test("another organization cannot read, write or see a wiki, even of a repository it could name", () => {
  const { lab, repo } = setup();
  lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Secret", body: "client a data" });
  error(() => lab.wikiPages("bob", "client-a", repo.id), "forbidden");
  error(() => lab.wikiPage("bob", "client-a", repo.id, "secret"), "forbidden");
  error(() => lab.saveWikiPage("bob", "client-a", repo.id, { title: "Secret", body: "pwned" }), "forbidden");
  error(() => lab.deleteWikiPage("bob", "client-a", repo.id, "secret"), "forbidden");
  const other = lab.createRepository("bob", "client-b", "other");
  assert.deepEqual(lab.wikiPages("bob", "client-b", other.id), []);
});

test("wiki pages survive a reload from storage", () => {
  const { lab, repo, storage } = setup();
  lab.saveWikiPage("writer-1", "client-a", repo.id, { title: "Keep", body: "stored" });
  const reloaded = new Labyrinth({
    storage,
    entitled: () => true,
    can: () => true,
    canProvision: (cid, org) => cid === (org === "client-a" ? "alice" : "bob"),
    clock: () => new Date("2026-12-04T06:00:00Z"),
  });
  assert.equal(reloaded.wikiPage("reader-1", "client-a", repo.id, "keep").body, "stored");
});
