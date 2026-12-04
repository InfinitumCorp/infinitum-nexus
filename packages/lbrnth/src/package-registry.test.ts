import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { PACKAGE_MAX_BYTES, checkPackageBytes, validPackageName } from "./package-registry.ts";

const T0 = Date.parse("2026-12-03T06:00:00Z");
const b64 = (s: string) => Buffer.from(s).toString("base64");
/** A gzip header followed by bytes: enough to pass the npm tarball check without shipping a real archive. */
const TGZ = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.from("tarball-body")]).toString("base64");

function setup() {
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(), limits: {},
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date(T0),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  lab.setMember("alice", "client-a", "wendy", "writer");
  lab.setMember("alice", "client-a", "rita", "reader");
  return { lab };
}

test("npm names must be scoped to the publishing organization; generic names are plain", () => {
  assert.equal(validPackageName("client-a", "npm", "@client-a/core", true), "@client-a/core");
  assert.throws(() => validPackageName("client-a", "npm", "@client-b/core", true), { code: "forbidden" });
  assert.throws(() => validPackageName("client-a", "npm", "core", true), { code: "forbidden" });
  assert.throws(() => validPackageName("client-a", "npm", "@Client-A/core", true), { code: "invalid" });
  assert.equal(validPackageName("client-a", "generic", "dataset-2026", true), "dataset-2026");
  assert.throws(() => validPackageName("client-a", "generic", "../escape", true), { code: "invalid" });
});

test("npm bytes must be gzip; empty and oversized bytes are refused", () => {
  assert.doesNotThrow(() => checkPackageBytes("npm", Buffer.from(TGZ, "base64")));
  assert.throws(() => checkPackageBytes("npm", Buffer.from("plain text")), /gzip/);
  assert.throws(() => checkPackageBytes("generic", new Uint8Array(0)), /empty/);
  assert.throws(() => checkPackageBytes("generic", new Uint8Array(PACKAGE_MAX_BYTES + 1)), /at most/);
});

test("publishing is writer-only, versions are immutable, and downloads verify integrity", () => {
  const { lab } = setup();
  const v = lab.publishPackage("wendy", "client-a", { kind: "npm", name: "@client-a/core", version: "1.0.0", content: TGZ });
  assert.equal(v.version, "1.0.0");
  assert.match(v.integrity, /^sha512-/);
  assert.throws(() => lab.publishPackage("rita", "client-a", { kind: "npm", name: "@client-a/core", version: "1.0.1", content: TGZ }), { code: "forbidden" });
  assert.throws(() => lab.publishPackage("wendy", "client-a", { kind: "npm", name: "@client-a/core", version: "1.0.0", content: TGZ }), { code: "conflict" });
  assert.throws(() => lab.publishPackage("wendy", "client-a", { kind: "npm", name: "@client-a/core", version: "v1", content: TGZ }), { code: "invalid" });

  const listed = lab.packages("rita", "client-a", "npm");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].versions.length, 1);
  assert.equal("content" in listed[0].versions[0], false, "listings never carry bytes");

  const file = lab.packageFile("rita", "client-a", "npm", "@client-a/core", "1.0.0");
  assert.equal(Buffer.from(file.content, "base64").toString("utf8"), Buffer.from(TGZ, "base64").toString("utf8"));
  assert.equal(file.integrity, v.integrity);
});

test("packages are isolated per organization: another tenant sees and fetches nothing", () => {
  const { lab } = setup();
  lab.publishPackage("wendy", "client-a", { kind: "generic", name: "dataset", version: "1.0.0", content: b64("rows") });
  assert.throws(() => lab.packages("alice", "client-b", "generic"), { code: "forbidden" }, "a non-member gets the same refusal as a missing org");
  assert.deepEqual(lab.packages("bob", "client-b", "generic"), [], "the other tenant's owner sees only its own packages");
  assert.throws(() => lab.packageFile("bob", "client-b", "generic", "dataset", "1.0.0"), { code: "not_found" });
  assert.throws(() => lab.packageFile("alice", "client-a", "generic", "dataset", "9.9.9"), { code: "not_found" });
});

test("only administrators delete a version; shared bytes stay while another version uses them", () => {
  const { lab } = setup();
  lab.publishPackage("wendy", "client-a", { kind: "generic", name: "dataset", version: "1.0.0", content: b64("same") });
  lab.publishPackage("wendy", "client-a", { kind: "generic", name: "dataset", version: "1.0.1", content: b64("same") });
  assert.throws(() => lab.deletePackageVersion("wendy", "client-a", "generic", "dataset", "1.0.0"), { code: "forbidden" });
  lab.deletePackageVersion("alice", "client-a", "generic", "dataset", "1.0.0");
  assert.equal(lab.packageFile("alice", "client-a", "generic", "dataset", "1.0.1").size, 4, "the shared bytes survive");
  lab.deletePackageVersion("alice", "client-a", "generic", "dataset", "1.0.1");
  assert.deepEqual(lab.packages("alice", "client-a", "generic"), [], "a package with no versions is removed");
  assert.throws(() => lab.packageFile("alice", "client-a", "generic", "dataset", "1.0.1"), { code: "not_found" });
});

test("an unknown package kind is refused", () => {
  const { lab } = setup();
  assert.throws(() => lab.packages("alice", "client-a", "pypi"), { code: "invalid" });
});
