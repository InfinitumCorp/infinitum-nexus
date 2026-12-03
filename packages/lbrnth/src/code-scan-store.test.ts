import { test } from "node:test";
import assert from "node:assert/strict";
import { CODE_SCAN_RECORDS, CODE_SCAN_STORED_FINDINGS, codeScanRecord, parseSarif } from "./code-scanning.ts";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

function setup() {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date("2026-12-03T06:00:00Z"),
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

function sarif(results: number, level = "error", tool = "scanner-one", uri = "src/main.ts"): string {
  return JSON.stringify({
    version: "2.1.0",
    runs: [{
      tool: { driver: { name: tool } },
      results: Array.from({ length: results }, (_, i) => ({
        ruleId: `RULE-${i % 3}`, level, message: { text: `finding ${i}` },
        locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: i + 1 } } }],
      })),
    }],
  });
}

test("a writer uploads a scan for a commit and a reader reads it back with counts", () => {
  const { lab, repo, commit } = setup();
  const up = lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarif(3, "error"));
  assert.equal(up.commit, commit.id);
  assert.deepEqual(up.tools, ["scanner-one"]);
  assert.deepEqual(up.counts, { none: 0, note: 0, warning: 0, error: 3 });
  assert.equal(up.total, 3);
  assert.equal(up.truncated, false);
  const read = lab.codeScans("alice", "client-a", repo.id, commit.id);
  assert.equal(read.length, 1);
  assert.equal(read[0].findings[0].path, "src/main.ts");
  assert.equal(read[0].findings[0].line, 1);
});

test("scans are listed for the repository and can be filtered by commit", () => {
  const { lab, repo, commit } = setup();
  const second = lab.commit("alice", "client-a", repo.id, {
    branch: "main", expectedHead: commit.id, message: "Second", changes: { "src/other.ts": "y" },
  });
  lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarif(1));
  lab.uploadCodeScan("alice", "client-a", repo.id, second.id, sarif(2));
  assert.equal(lab.codeScans("alice", "client-a", repo.id).length, 2);
  assert.equal(lab.codeScans("alice", "client-a", repo.id, second.id)[0].total, 2);
});

test("only writers may upload; readers can read", () => {
  const { lab, repo, commit } = setup();
  lab.setMember("alice", "client-a", "carol", "reader");
  assert.throws(() => lab.uploadCodeScan("carol", "client-a", repo.id, commit.id, sarif(1)),
    (e: unknown) => e instanceof LabyrinthError && e.code === "forbidden");
  lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarif(1));
  assert.equal(lab.codeScans("carol", "client-a", repo.id).length, 1);
});

test("tenant isolation: another client cannot upload to or read a repository's scans", () => {
  const { lab, repo, commit } = setup();
  lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarif(1));
  assert.throws(() => lab.codeScans("bob", "client-a", repo.id), (e: unknown) => e instanceof LabyrinthError && e.code === "forbidden");
  assert.throws(() => lab.uploadCodeScan("bob", "client-a", repo.id, commit.id, sarif(1)), (e: unknown) => e instanceof LabyrinthError && e.code === "forbidden");
  // The same refusal as a missing organization: no cross-client enumeration of repository ids.
  assert.throws(() => lab.codeScans("bob", "client-b", repo.id), (e: unknown) => e instanceof LabyrinthError && e.code === "not_found");
});

test("invalid SARIF and unknown commits are refused with safe messages", () => {
  const { lab, repo, commit } = setup();
  assert.throws(() => lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, "{not json"), (e: unknown) => e instanceof LabyrinthError && e.code === "invalid");
  assert.throws(() => lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, JSON.stringify({ version: "2.0.0", runs: [] })), (e: unknown) => e instanceof LabyrinthError && e.code === "invalid");
  assert.throws(() => lab.uploadCodeScan("alice", "client-a", repo.id, "missing-commit", sarif(1)), (e: unknown) => e instanceof LabyrinthError && e.code === "not_found");
});

test("each repository keeps only its newest scan records", () => {
  const { lab, repo, commit } = setup();
  for (let i = 0; i < CODE_SCAN_RECORDS + 5; i++) lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarif(1, "note", `tool-${i}`));
  const kept = lab.codeScans("alice", "client-a", repo.id);
  assert.equal(kept.length, CODE_SCAN_RECORDS);
  assert.deepEqual(kept[0].tools, ["tool-5"], "the oldest records were dropped");
});

test("counts cover every finding even when stored findings are capped", () => {
  const { lab, repo, commit } = setup();
  const total = CODE_SCAN_STORED_FINDINGS + 25;
  const up = lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarif(total, "warning"));
  assert.equal(up.total, total);
  assert.equal(up.counts.warning, total);
  assert.equal(up.truncated, true);
  const stored = lab.codeScans("alice", "client-a", repo.id, commit.id)[0];
  assert.equal(stored.findings.length, CODE_SCAN_STORED_FINDINGS);
});

test("uploads are audited by action, without the scan content", () => {
  const { lab, repo, commit } = setup();
  lab.uploadCodeScan("alice", "client-a", repo.id, commit.id, sarif(1, "error", "secret-tool-name"));
  const entry = lab.audit("alice", "client-a").find(e => e.action === "code-scan.upload");
  assert.ok(entry, "upload is in the audit log");
  assert.equal(entry.repoId, repo.id);
  assert.equal(JSON.stringify(entry).includes("secret-tool-name"), false, "audit does not carry scan content");
});

test("codeScanRecord is pure: counts and tool names come from the findings", () => {
  const findings = parseSarif(sarif(2, "note", "alpha"));
  const record = codeScanRecord("c1", "2026-12-03T06:00:00.000Z", findings);
  assert.equal(record.total, 2);
  assert.deepEqual(record.counts, { none: 0, note: 2, warning: 0, error: 0 });
  assert.deepEqual(record.tools, ["alpha"]);
  assert.equal(record.truncated, false);
});
