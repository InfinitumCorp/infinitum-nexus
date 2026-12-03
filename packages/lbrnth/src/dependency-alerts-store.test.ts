import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, LabyrinthError, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import type { Advisory } from "./dependency-alerts.ts";

const LOCK = JSON.stringify({
  name: "client-app",
  lockfileVersion: 3,
  packages: {
    "": { name: "client-app", version: "1.0.0" },
    "node_modules/lodash": { version: "4.17.20", resolved: "https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz" },
    "node_modules/left-pad": { version: "1.3.0", resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz" },
  },
});

const ADVISORIES: Advisory[] = [{
  id: "ADV-TEST-0001",
  packageName: "lodash",
  vulnerableRange: "<4.17.21",
  severity: "high",
  summary: "Test advisory for a prototype issue",
  patchedVersion: "4.17.21",
}];

function setup(advisories?: readonly Advisory[]) {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date("2026-12-03T06:00:00Z"),
    advisories,
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  const repo = lab.createRepository("alice", "client-a", "app");
  const commit = lab.commit("alice", "client-a", repo.id, {
    branch: "main", expectedHead: null, message: "Lock", changes: { "package-lock.json": LOCK },
  });
  return { lab, repo, commit };
}

test("a configured advisory list produces an alert for the locked version only", () => {
  const { lab, repo, commit } = setup(ADVISORIES);
  const out = lab.dependencyAlerts("alice", "client-a", repo.id, commit.id);
  assert.equal(out.advisorySource, "configured");
  assert.equal(out.lockedPackages, 2);
  assert.deepEqual(out.alerts, [{
    advisoryId: "ADV-TEST-0001",
    packageName: "lodash",
    installedVersion: "4.17.20",
    severity: "high",
    summary: "Test advisory for a prototype issue",
    patchedVersion: "4.17.21",
  }]);
});

test("with no advisory list the answer says no source is configured, never a clean result", () => {
  const { lab, repo, commit } = setup();
  const out = lab.dependencyAlerts("alice", "client-a", repo.id, commit.id);
  assert.equal(out.advisorySource, "none");
  assert.deepEqual(out.alerts, []);
  assert.equal(out.lockedPackages, 2);
});

test("a commit without a package-lock.json is not_found", () => {
  const { lab } = setup(ADVISORIES);
  const docs = lab.createRepository("alice", "client-a", "docs");
  const bare = lab.commit("alice", "client-a", docs.id, {
    branch: "main", expectedHead: null, message: "Docs", changes: { "README.md": "hi\n" },
  });
  assert.throws(() => lab.dependencyAlerts("alice", "client-a", docs.id, bare.id),
    (e: unknown) => e instanceof LabyrinthError && e.code === "not_found");
});

test("an unsupported lockfile version is refused as invalid", () => {
  const lab = new Labyrinth({
    storage: new MemoryStorage(),
    entitled: () => true,
    can: () => true,
    canProvision: () => true,
    clock: () => new Date("2026-12-03T06:00:00Z"),
    advisories: ADVISORIES,
  });
  lab.createOrganization("alice", "client-a", "Client A");
  const repo = lab.createRepository("alice", "client-a", "old");
  const commit = lab.commit("alice", "client-a", repo.id, {
    branch: "main", expectedHead: null, message: "Old lock", changes: { "package-lock.json": JSON.stringify({ lockfileVersion: 1, dependencies: {} }) },
  });
  assert.throws(() => lab.dependencyAlerts("alice", "client-a", repo.id, commit.id),
    (e: unknown) => e instanceof LabyrinthError && e.code === "invalid");
});

test("readers may read alerts; another organization cannot see the repository's alerts", () => {
  const { lab, repo, commit } = setup(ADVISORIES);
  lab.setMember("alice", "client-a", "carol", "reader");
  assert.equal(lab.dependencyAlerts("carol", "client-a", repo.id, commit.id).alerts.length, 1);
  assert.throws(() => lab.dependencyAlerts("bob", "client-b", repo.id, commit.id),
    (e: unknown) => e instanceof LabyrinthError);
});

test("a malformed advisory list is refused when the service starts", () => {
  assert.throws(() => setup([{ ...ADVISORIES[0], vulnerableRange: "~4.17.0" }]),
    (e: unknown) => e instanceof LabyrinthError && e.code === "invalid");
  assert.throws(() => setup([{ ...ADVISORIES[0], severity: "severe" as never }]),
    (e: unknown) => e instanceof LabyrinthError && e.code === "invalid");
});
