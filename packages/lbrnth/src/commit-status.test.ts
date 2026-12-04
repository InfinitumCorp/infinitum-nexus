import { test } from "node:test";
import assert from "node:assert/strict";
import { CODE_SCANNING_CONTEXT, COMMIT_STATUS_DESCRIPTION_CHARS, CommitStatusError, cleanStatusDescription, codeScanStatus, commitRollup, latestStatuses, validStatusContext, validStatusState } from "./commit-status.ts";
import type { StoredCommitStatus } from "./commit-status.ts";

const at = "2026-12-03T06:00:00Z";
const status = (commit: string, context: string, state: StoredCommitStatus["state"]): StoredCommitStatus => ({ commit, context, state, description: "", at });

test("status contexts are short, ASCII and cannot be path-like or empty", () => {
  assert.equal(validStatusContext("ci/unit-tests"), "ci/unit-tests");
  assert.equal(validStatusContext("labyrinth/code-scanning"), CODE_SCANNING_CONTEXT);
  for (const bad of ["", "/leading", "trailing/", "a//b", "has space", "../escape", "x".repeat(101), 7, null, "ünïcode"]) {
    assert.throws(() => validStatusContext(bad), CommitStatusError, String(bad));
  }
});

test("only the four known states are accepted", () => {
  for (const ok of ["pending", "success", "failure", "error"]) assert.equal(validStatusState(ok), ok);
  for (const bad of ["ok", "SUCCESS", "", undefined, 1]) assert.throws(() => validStatusState(bad), CommitStatusError);
});

test("descriptions are plain text: control characters are replaced and the length is capped", () => {
  assert.equal(cleanStatusDescription(undefined), "");
  assert.equal(cleanStatusDescription("  line one\nline two\u0007  "), "line one line two");
  assert.throws(() => cleanStatusDescription("x".repeat(COMMIT_STATUS_DESCRIPTION_CHARS + 1)), CommitStatusError);
  assert.throws(() => cleanStatusDescription(42), CommitStatusError);
});

test("the code-scanning gate fails on any error-level finding and passes otherwise", () => {
  const none = { none: 0, note: 0, warning: 0, error: 0 };
  assert.deepEqual(codeScanStatus(none, 0), { state: "success", description: "No error-level findings" });
  assert.deepEqual(codeScanStatus({ ...none, warning: 2, note: 1 }, 3), { state: "success", description: "No error-level findings; 3 warning or note" });
  assert.deepEqual(codeScanStatus({ ...none, error: 1, warning: 4 }, 5), { state: "failure", description: "1 error-level finding of 5" });
  assert.equal(codeScanStatus({ ...none, error: 2 }, 2).description, "2 error-level findings of 2");
});

test("latest status per context wins, scoped to one commit", () => {
  const list = [
    status("c1", "ci/test", "failure"),
    status("c2", "ci/test", "success"),
    status("c1", "ci/test", "success"),
    status("c1", "ci/lint", "pending"),
  ];
  assert.deepEqual(latestStatuses(list, "c1").map(s => [s.context, s.state]), [
    ["ci/lint", "pending"],
    ["ci/test", "success"],
  ]);
  assert.deepEqual(latestStatuses(list, "c3"), []);
});

test("rollup: a required context with no status is pending, a failure wins, and nothing reported is pending", () => {
  const green = [{ context: "ci/test", state: "success" as const }];
  assert.equal(commitRollup(green), "success");
  assert.equal(commitRollup(green, ["ci/test", "ci/lint"]), "pending");
  assert.equal(commitRollup([...green, { context: "ci/lint", state: "error" as const }], ["ci/test", "ci/lint"]), "failure");
  assert.equal(commitRollup([{ context: "optional", state: "failure" as const }], ["ci/test"]), "pending");
  assert.equal(commitRollup([]), "pending");
});
