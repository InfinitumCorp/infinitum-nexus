import { test } from "node:test";
import assert from "node:assert/strict";
import { changedPaths, codeOwnerGaps, ownersForPath, parseCodeOwners, patternMatcher } from "./codeowners.ts";
import { LabyrinthError } from "./model.ts";

const owners = (text: string, path: string) => ownersForPath(parseCodeOwners(text), path);

test("patterns follow GitHub CODEOWNERS: anchored, any-depth, directories and globs", () => {
  assert.ok(patternMatcher("*.js").test("src/deep/app.js"), "a bare pattern matches at any depth");
  assert.ok(!patternMatcher("*.js").test("src/app.ts"));
  assert.ok(patternMatcher("/docs/").test("docs/a/b.md"), "a directory pattern covers everything beneath it");
  assert.ok(!patternMatcher("/docs/").test("src/docs/a.md"), "an anchored pattern does not match deeper");
  assert.ok(patternMatcher("apps/*/src").test("apps/web/src/index.ts"));
  assert.ok(patternMatcher("apps/*").test("apps/web/src/index.ts"), "a matched directory covers everything beneath it");
  assert.ok(!patternMatcher("apps/*").test("lib/apps/x.ts"), "an anchored pattern starts at the root");
  assert.ok(patternMatcher("**/secrets").test("a/b/secrets/key.pem"));
  assert.ok(patternMatcher("docs/**/guide.md").test("docs/a/b/guide.md"));
  assert.ok(patternMatcher("docs/**/guide.md").test("docs/guide.md"), "** also matches zero segments");
  assert.ok(!patternMatcher("file?.txt").test("file10.txt"), "? matches one character only");
});

test("the last matching line wins and unmatched paths have no owners", () => {
  const text = [
    "# owners",
    "*            @11111111-aaaa",
    "/apps/billing/ @22222222-bbbb @33333333-cccc",
    "",
    "/apps/billing/legacy.ts   @44444444-dddd",
  ].join("\n");
  assert.deepEqual(owners(text, "README.md"), ["11111111-aaaa"]);
  assert.deepEqual(owners(text, "apps/billing/index.ts"), ["22222222-bbbb", "33333333-cccc"]);
  assert.deepEqual(owners(text, "apps/billing/legacy.ts"), ["44444444-dddd"]);
  assert.deepEqual(owners("docs/ @x", "src/a.ts"), []);
});

test("comments, CRLF, negations and trailing comments are handled", () => {
  const rules = parseCodeOwners("docs/ @team-docs # docs team\r\n!docs/keep.md @nobody\r\n");
  assert.equal(rules.length, 1, "negated lines are skipped, not applied");
  assert.deepEqual(rules[0].owners, ["team-docs"]);
});

test("malformed owners and oversized files are refused, never silently dropped", () => {
  assert.throws(() => parseCodeOwners("docs/ @bad owner!"), LabyrinthError);
  assert.throws(() => parseCodeOwners("docs/ @" + "a".repeat(120)), LabyrinthError);
  assert.throws(() => parseCodeOwners("../etc @x"), LabyrinthError);
  assert.throws(() => parseCodeOwners("x".repeat(300 * 1024)), /256 KiB/);
});

test("changed paths are the union of added, removed and edited blobs", () => {
  const before = { "a.txt": "1", "b.txt": "2", "gone.txt": "3" };
  const after = { "a.txt": "1", "b.txt": "9", "new.txt": "4" };
  assert.deepEqual(changedPaths(before, after), ["b.txt", "gone.txt", "new.txt"]);
  assert.deepEqual(changedPaths(after, after), []);
});

test("a changed path needs an approval from one of its owners", () => {
  // The catch-all comes first, so the later, more specific billing line wins for billing paths.
  const rules = parseCodeOwners("* @root-cid\n/apps/billing/ @alice-cid @bob-cid");
  const changed = ["apps/billing/pay.ts", "README.md"];
  assert.deepEqual(codeOwnerGaps(rules, changed, []), [
    { path: "apps/billing/pay.ts", owners: ["alice-cid", "bob-cid"] },
    { path: "README.md", owners: ["root-cid"] },
  ]);
  assert.deepEqual(codeOwnerGaps(rules, changed, ["bob-cid"]), [{ path: "README.md", owners: ["root-cid"] }]);
  assert.deepEqual(codeOwnerGaps(rules, changed, ["@ROOT-CID", "alice-cid"]), [], "owner names compare case-insensitively, with or without @");
  const scoped = parseCodeOwners("/apps/billing/ @alice-cid");
  assert.deepEqual(codeOwnerGaps(scoped, ["docs/none.md"], []), [], "a path with no owners needs no approval");
});

test("team and email owners never match a client id, so the gate stays closed", () => {
  const rules = parseCodeOwners("/secure/ @org/security-team ops@example.test");
  assert.deepEqual(codeOwnerGaps(rules, ["secure/key.pem"], ["client-1"]).length, 1);
});
