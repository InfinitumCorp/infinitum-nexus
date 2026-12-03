import { test } from "node:test";
import assert from "node:assert/strict";
import { gitAdvertisement, gitBasicToken, gitService, pktLine, GIT_PATH } from "./git-protocol.ts";
import { LabyrinthError } from "./model.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);

test("pkt-line prefixes the total length, flush is 0000", () => {
  assert.equal(pktLine("hi\n").toString("ascii"), "0007hi\n");
  assert.throws(() => pktLine("x".repeat(65520)), (e: unknown) => e instanceof LabyrinthError && e.code === "invalid");
});

test("advertisement starts with the service header, then HEAD with symref and sha256 caps", () => {
  const body = gitAdvertisement("git-upload-pack", { head: "main", refs: [{ name: "refs/heads/main", id: A }, { name: "refs/tags/v1", id: B }] }).toString("binary");
  assert.ok(body.startsWith("001e# service=git-upload-pack\n0000"));
  assert.ok(body.includes(`${A} HEAD\0symref=HEAD:refs/heads/main object-format=sha256 agent=labyrinth/0.1\n`));
  assert.ok(body.includes(`${A} refs/heads/main\n`));
  assert.ok(body.includes(`${B} refs/tags/v1\n`));
  assert.ok(body.endsWith("0000"));
  assert.ok(!body.includes("sha1"));
});

test("empty repository advertises capabilities^{} with the zero id", () => {
  const body = gitAdvertisement("git-receive-pack", { head: null, refs: [] }).toString("binary");
  assert.ok(body.includes(`${"0".repeat(64)} capabilities^{}\0object-format=sha256`));
  assert.ok(body.startsWith("001f# service=git-receive-pack\n"));
});

test("invalid ref names and object ids are refused before reaching a client", () => {
  assert.throws(() => gitAdvertisement("git-upload-pack", { head: null, refs: [{ name: "refs/heads/a..b", id: A }] }), LabyrinthError);
  assert.throws(() => gitAdvertisement("git-upload-pack", { head: null, refs: [{ name: "refs/heads/ok", id: "not-hex" }] }), LabyrinthError);
  assert.throws(() => gitAdvertisement("git-upload-pack", { head: null, refs: [{ name: "HEAD", id: A }] }), LabyrinthError);
});

test("only the two smart services are accepted", () => {
  assert.equal(gitService("git-upload-pack"), "git-upload-pack");
  assert.throws(() => gitService("git-foo"), LabyrinthError);
  assert.throws(() => gitService(undefined), LabyrinthError);
});

test("HTTP Basic carries the token as the password; Bearer is not used here", () => {
  const basic = (s: string) => `Basic ${Buffer.from(s).toString("base64")}`;
  assert.equal(gitBasicToken(basic("x-token:secret-value")), "secret-value");
  assert.equal(gitBasicToken(basic("lbrnth_abc")), "lbrnth_abc");
  assert.equal(gitBasicToken(basic(":")), undefined);
  assert.equal(gitBasicToken("Bearer abc"), undefined);
  assert.equal(gitBasicToken(null), undefined);
});

test("git path matches only /git/<org>/<repo>.git/<smart route>", () => {
  assert.ok(GIT_PATH.test("/git/client-a/repo1.git/info/refs"));
  assert.ok(GIT_PATH.test("/git/client-a/repo1.git/git-upload-pack"));
  assert.ok(!GIT_PATH.test("/git/../repo1.git/info/refs"));
  assert.ok(!GIT_PATH.test("/git/client-a/repo1/info/refs"));
  assert.ok(!GIT_PATH.test("/git/client-a/repo1.git/objects/x"));
});
