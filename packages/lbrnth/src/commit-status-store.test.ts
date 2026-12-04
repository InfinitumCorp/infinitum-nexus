import { test } from "node:test";
import assert from "node:assert/strict";
import { CODE_SCANNING_CONTEXT, COMMIT_STATUS_MAX } from "./commit-status.ts";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

function setup(limits: LabyrinthOptions["limits"] = {}, clock: LabyrinthOptions["clock"] = () => new Date("2026-12-03T06:00:00Z")) {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    limits,
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock,
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  const repo = lab.createRepository("alice", "client-a", "private-code");
  const commit = lab.commit("alice", "client-a", repo.id, {
    branch: "main", expectedHead: null, message: "Initial", changes: { "src/main.ts": "export const x = 1;\n" },
  });
  return { lab, repo, commit };
}

const clean = { none: 0, note: 0, warning: 0, error: 0 };
const sarifWithErrors = (errors: number) => JSON.stringify({
  version: "2.1.0",
  runs: [{
    tool: { driver: { name: "scanner" } },
    results: Array.from({ length: errors }, (_, i) => ({
      ruleId: "R1", level: "error", message: { text: `e${i}` },
      locations: [{ physicalLocation: { artifactLocation: { uri: "src/main.ts" }, region: { startLine: i + 1 } } }],
    })),
  }],
});

test("a writer sets a named status and a reader sees the rollup for the commit", () => {
  const { lab, repo, commit } = setup();
  lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: "ci/test", state: "success", description: "42 passed" });
  lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: "ci/lint", state: "pending" });
  const read = lab.commitStatuses("alice", "client-a", repo.id, commit.id, ["ci/test", "ci/lint"]);
  assert.equal(read.state, "pending");
  assert.deepEqual(read.statuses.map(s => [s.context, s.state]), [["ci/lint", "pending"], ["ci/test", "success"]]);
  lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: "ci/lint", state: "failure", description: "2 errors" });
  const failed = lab.commitStatuses("alice", "client-a", repo.id, commit.id, ["ci/test", "ci/lint"]);
  assert.equal(failed.state, "failure");
  assert.equal(failed.statuses.find(s => s.context === "ci/lint")?.description, "2 errors");
});

test("invalid context, state or description is refused with a safe message", () => {
  const { lab, repo, commit } = setup();
  assert.throws(() => lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: "../x", state: "success" }), (err: unknown) => err instanceof LabyrinthError && err.code === "invalid");
  assert.throws(() => lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: "ci/test", state: "maybe" }), (err: unknown) => err instanceof LabyrinthError && err.code === "invalid");
  assert.throws(() => lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: "ci/test", state: "success", description: "x".repeat(300) }), (err: unknown) => err instanceof LabyrinthError && err.code === "invalid");
});

test("an unknown commit is refused and nothing is stored", () => {
  const { lab, repo, commit } = setup();
  assert.throws(() => lab.setCommitStatus("alice", "client-a", repo.id, "missing", { context: "ci/test", state: "success" }), (err: unknown) => err instanceof LabyrinthError && err.code === "not_found");
  assert.equal(lab.commitStatuses("alice", "client-a", repo.id, commit.id).statuses.length, 0);
});

test("a code-scanning upload also sets the code-scanning gate on the commit", () => {
  const { lab, repo, commit } = setup();
  const failing = lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarifWithErrors(2));
  assert.equal(failing.status, "failure");
  assert.equal(lab.commitStatuses("alice", "client-a", repo.id, commit.id).statuses.find(s => s.context === CODE_SCANNING_CONTEXT)?.state, "failure");
  lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarifWithErrors(0));
  const gate = lab.commitStatuses("alice", "client-a", repo.id, commit.id, [CODE_SCANNING_CONTEXT]);
  assert.equal(gate.state, "success");
  assert.equal(gate.statuses[0].description, "No error-level findings");
});

test("another organization cannot read or set statuses on this repository", () => {
  const { lab, repo, commit } = setup();
  lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: "ci/test", state: "success" });
  assert.throws(() => lab.commitStatuses("bob", "client-b", repo.id, commit.id), (err: unknown) => err instanceof LabyrinthError);
  assert.throws(() => lab.setCommitStatus("bob", "client-b", repo.id, commit.id, { context: "ci/test", state: "failure" }), (err: unknown) => err instanceof LabyrinthError);
});

test("statuses are capped per repository and the newest are kept", () => {
  // Each write lands in its own minute so the per-organization request budget never interferes with the cap.
  let minute = 0;
  const { lab, repo, commit } = setup({}, () => new Date(Date.UTC(2026, 11, 3) + minute++ * 60_000));
  for (let i = 0; i < COMMIT_STATUS_MAX + 5; i++) {
    lab.setCommitStatus("alice", "client-a", repo.id, commit.id, { context: `ci/job-${i}`, state: "success" });
  }
  const read = lab.commitStatuses("alice", "client-a", repo.id, commit.id);
  assert.equal(read.statuses.length, COMMIT_STATUS_MAX);
  assert.ok(read.statuses.some(s => s.context === `ci/job-${COMMIT_STATUS_MAX + 4}`));
  assert.ok(!read.statuses.some(s => s.context === "ci/job-0"));
});
