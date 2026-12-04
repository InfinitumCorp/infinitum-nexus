import { test } from "node:test";
import assert from "node:assert/strict";
import { labyrinthCommand } from "./http.ts";
import { authenticatedSetup } from "./test-setup.ts";
import { LabyrinthError } from "./model.ts";

const error = (fn: () => unknown, code?: LabyrinthError["code"]) =>
  assert.throws(fn, (e: unknown) => e instanceof LabyrinthError && (code === undefined || e.code === code));

async function setupRepo() {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body }) as any;
  const repo = send({ action: "create", name: "wiki-http" });
  return { s, send, repo };
}

test("HTTP wiki flow: create, edit with revision check, list, read history and delete", async () => {
  const { send, repo } = await setupRepo();
  const created = send({ action: "save-wiki-page", repo: repo.id, title: "Getting Started", body: "Hello" });
  assert.equal(created.slug, "getting-started");
  assert.equal(created.revision, 1);

  const edited = send({ action: "save-wiki-page", repo: repo.id, slug: "getting-started", title: "Getting Started", body: "Hello again", expectedRevision: 1 });
  assert.equal(edited.revision, 2);

  error(() => send({ action: "save-wiki-page", repo: repo.id, slug: "getting-started", title: "Getting Started", body: "stale", expectedRevision: 1 }), "conflict");

  const list = send({ action: "wiki-pages", repo: repo.id });
  assert.equal(list.length, 1);
  assert.equal("history" in list[0], false);

  const page = send({ action: "wiki-page", repo: repo.id, slug: "getting-started" });
  assert.equal(page.body, "Hello again");
  assert.equal(page.history.length, 2);

  send({ action: "delete-wiki-page", repo: repo.id, slug: "getting-started" });
  assert.equal(send({ action: "wiki-pages", repo: repo.id }).length, 0);
  error(() => send({ action: "wiki-page", repo: repo.id, slug: "getting-started" }), "not_found");
});

test("HTTP wiki commands reject malformed input before reaching the service", async () => {
  const { send, repo } = await setupRepo();
  error(() => send({ action: "save-wiki-page", repo: repo.id, title: "Bad", body: 42 }), "invalid");
  error(() => send({ action: "save-wiki-page", repo: repo.id, title: "Bad", expectedRevision: -1 }), "invalid");
  error(() => send({ action: "save-wiki-page", repo: repo.id, title: "", body: "x" }), "invalid");
  error(() => send({ action: "wiki-page", repo: repo.id, slug: 7 }), "invalid");
});

test("HTTP wiki commands never cross organizations", async () => {
  const { send, repo } = await setupRepo();
  send({ action: "save-wiki-page", repo: repo.id, title: "Private", body: "client data" });
  const other = await authenticatedSetup();
  const foreign = (body: Record<string, unknown>) => labyrinthCommand(other.auth, other.token, { product: "veil", ...body });
  error(() => foreign({ action: "wiki-pages", repo: repo.id }));
  error(() => foreign({ action: "wiki-page", repo: repo.id, slug: "private" }));
  error(() => foreign({ action: "save-wiki-page", repo: repo.id, title: "Injected", body: "x" }));
  error(() => foreign({ action: "delete-wiki-page", repo: repo.id, slug: "private" }));
  assert.equal(send({ action: "wiki-page", repo: repo.id, slug: "private" }).body, "client data");
});
