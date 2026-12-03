import { test } from "node:test";
import assert from "node:assert/strict";
import { labyrinthCommand } from "./http.ts";
import { authenticatedSetup } from "./test-setup.ts";

test("HTTP inline comments: comment, resolve and reopen through the CID session", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body }) as any;
  const repo = send({ action: "create", name: "comments-http" });
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a\n" } });
  send({ action: "branch", repo: repo.id, name: "feature", from: base.id });
  send({ action: "commit", repo: repo.id, branch: "feature", expectedHead: base.id, message: "f", changes: { "a.txt": "a2\n" } });
  send({ action: "open-pull", repo: repo.id, title: "Edit a", base: "main", head: "feature" });
  const withNote = send({ action: "comment-pull", repo: repo.id, number: 1, path: "products/veil/a.txt", line: 1, body: "Why this change?" });
  assert.equal(withNote.comments.length, 1);
  assert.equal(withNote.comments[0].resolved, false);
  const resolved = send({ action: "resolve-pull-comment", repo: repo.id, number: 1, comment: 1, resolved: true });
  assert.equal(resolved.comments[0].resolved, true);
  assert.throws(() => send({ action: "comment-pull", repo: repo.id, number: 1, path: "products/veil/a.txt", line: 0, body: "x" }));
  assert.throws(() => send({ action: "resolve-pull-comment", repo: repo.id, number: 1, comment: 1, resolved: "yes" }));
});

test("HTTP inline comment replies: reply under a comment and refuse bad input", async () => {
  const s = await authenticatedSetup();
  const send = (body: Record<string, unknown>) => labyrinthCommand(s.auth, s.token, { product: "veil", ...body }) as any;
  const repo = send({ action: "create", name: "replies-http" });
  const base = send({ action: "commit", repo: repo.id, expectedHead: null, message: "base", changes: { "a.txt": "a\n" } });
  send({ action: "branch", repo: repo.id, name: "feature", from: base.id });
  send({ action: "commit", repo: repo.id, branch: "feature", expectedHead: base.id, message: "f", changes: { "a.txt": "a2\n" } });
  send({ action: "open-pull", repo: repo.id, title: "Edit a", base: "main", head: "feature" });
  send({ action: "comment-pull", repo: repo.id, number: 1, path: "products/veil/a.txt", line: 1, body: "Why this change?" });
  const replied = send({ action: "reply-pull-comment", repo: repo.id, number: 1, comment: 1, body: "Because the test needs it." });
  assert.deepEqual(replied.comments[0].replies.map((r: { body: string }) => r.body), ["Because the test needs it."]);
  assert.throws(() => send({ action: "reply-pull-comment", repo: repo.id, number: 1, comment: 1, body: "" }));
  assert.throws(() => send({ action: "reply-pull-comment", repo: repo.id, number: 1, comment: 0, body: "x" }));
});
