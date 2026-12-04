import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { CODE_SEARCH_MAX_MATCHES, codeSearchQueryError, searchDefaultBranches } from "./code-search.ts";

import type { Repository } from "./model.ts";

const T0 = Date.parse("2026-12-03T06:00:00Z");

function setup() {
  const now = { value: T0 };
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    limits: {},
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date(now.value),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  lab.setMember("alice", "client-a", "wendy", "writer");
  lab.setMember("alice", "client-a", "rita", "reader");
  const core = lab.createRepository("alice", "client-a", "core");
  const tools = lab.createRepository("alice", "client-a", "tools");
  lab.commit("alice", "client-a", core.id, {
    branch: "main", expectedHead: null, message: "init",
    changes: { "src/app.ts": "const Needle = 1;\nconst other = 2;\n", "docs/readme.md": "needle in docs\n" },
  });
  lab.commit("alice", "client-a", tools.id, {
    branch: "main", expectedHead: null, message: "init",
    changes: { "run.sh": "echo needle\n" },
  });
  return { lab, core, tools };
}

test("the query must be one line of 1 to 200 characters with no NUL", () => {
  assert.equal(codeSearchQueryError("abc"), null);
  for (const bad of ["", "a\nb", "a\0b", "x".repeat(201), 7, undefined]) {
    assert.match(codeSearchQueryError(bad) ?? "", /Search text/, String(bad));
  }
});

test("literal, case-insensitive matches come back in repository-name then path order with line numbers", () => {
  const { lab } = setup();
  const r = lab.searchCode("rita", "client-a", "needle");
  assert.deepEqual(r.matches.map(m => `${m.repo.name}:${m.path}:${m.line}`), [
    "core:docs/readme.md:1",
    "core:src/app.ts:1",
    "tools:run.sh:1",
  ]);
  assert.equal(r.matches[1].text, "const Needle = 1;");
  assert.equal(r.truncated, false);
  assert.equal(r.repositoriesSearched, 2);
  assert.equal(r.repositoriesSkipped, 0);
});

test("regular expression characters are plain text", () => {
  const { lab } = setup();
  assert.deepEqual(lab.searchCode("rita", "client-a", ".*").matches, []);
});

test("only the default branch is searched; a feature branch's text is invisible to search", () => {
  const { lab, core } = setup();
  const head = lab.history("alice", "client-a", core.id, "main")[0].id;
  lab.createBranch("alice", "client-a", core.id, "feature", head);
  lab.commit("alice", "client-a", core.id, {
    branch: "feature", expectedHead: head, message: "secret plan",
    changes: { "plan.txt": "unreleased-codename-zebra\n" },
  });
  assert.deepEqual(lab.searchCode("rita", "client-a", "zebra").matches, []);
});

test("another organization's repository never appears, and its own search sees only its own text", () => {
  const { lab } = setup();
  const bobRepo = lab.createRepository("bob", "client-b", "private-bob");
  lab.commit("bob", "client-b", bobRepo.id, {
    branch: "main", expectedHead: null, message: "init",
    changes: { "x.txt": "needle from client B\n" },
  });
  const a = lab.searchCode("rita", "client-a", "needle").matches;
  assert.equal(a.some(m => m.repo.name === "private-bob" || m.text.includes("client B")), false);
  const b = lab.searchCode("bob", "client-b", "needle").matches;
  assert.deepEqual(b.map(m => m.repo.name), ["private-bob"]);
});

test("a non-member of the organization gets the same refusal as a missing organization", () => {
  const { lab } = setup();
  assert.throws(() => lab.searchCode("mallory", "client-a", "needle"), /Labyrinth access denied|forbidden/i);
  assert.throws(() => lab.searchCode("mallory", "no-such-org", "needle"), /Labyrinth access denied|forbidden/i);
});

test("the search is written to the audit log by action name, with the query text never stored there", () => {
  const { lab } = setup();
  lab.searchCode("rita", "client-a", "needle");
  const entries = lab.audit("alice", "client-a");
  const last = entries[entries.length - 1];
  assert.equal(last.action, "search.code");
  assert.equal(JSON.stringify(entries).includes("needle"), false);
});

test("limit is bounded and matches past the limit set truncated", () => {
  const { lab } = setup();
  assert.throws(() => lab.searchCode("rita", "client-a", "needle", 0), /limit/);
  assert.throws(() => lab.searchCode("rita", "client-a", "needle", CODE_SEARCH_MAX_MATCHES + 1), /limit/);
  const r = lab.searchCode("rita", "client-a", "needle", 2);
  assert.equal(r.matches.length, 2);
  assert.equal(r.truncated, true);
});

test("binary, NUL-containing and non-UTF-8 files are skipped and counted", () => {
  const { lab } = setup();
  const repo = lab.createRepository("alice", "client-a", "blobs");
  lab.commit("alice", "client-a", repo.id, {
    branch: "main", expectedHead: null, message: "init",
    changes: { "data.bin": Uint8Array.of(0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01), "latin.txt": Uint8Array.of(0xff, 0xfe, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65) },
  });
  const r = lab.searchCode("rita", "client-a", "needle");
  assert.equal(r.skipped, 2);
  assert.equal(r.matches.some(m => m.repo.name === "blobs"), false);
});

test("an empty repository is counted as skipped, not as an error", () => {
  const { lab } = setup();
  lab.createRepository("alice", "client-a", "empty");
  const r = lab.searchCode("rita", "client-a", "needle");
  assert.equal(r.repositoriesSkipped, 1);
  assert.equal(r.repositoriesSearched, 2);
});

test("searchDefaultBranches reads only what it is given (pure function, no other tenant in scope)", () => {
  const repo: Repository = {
    id: "r1", name: "solo", visibility: "private", createdAt: new Date(T0).toISOString(),
    branches: { main: "c1" }, tags: {}, commits: [{ id: "c1", parent: null, tree: { "a.txt": "h1" }, author: "x", message: "m", at: new Date(T0).toISOString() }],
    objects: { h1: Buffer.from("Needle here\n").toString("base64") },
  };
  const r = searchDefaultBranches([repo], "needle", 10);
  assert.deepEqual(r.matches, [{ repo: { id: "r1", name: "solo" }, path: "a.txt", line: 1, text: "Needle here" }]);
  assert.deepEqual(searchDefaultBranches([], "needle", 10), { matches: [], truncated: false, skipped: 0, repositoriesSearched: 0, repositoriesSkipped: 0 });
});
