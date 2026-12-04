import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";

const T0 = Date.parse("2026-12-03T06:00:00Z");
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

test("the packument lists every published npm version with an origin-based tarball URL", () => {
  const { lab } = setup();
  lab.publishPackage("wendy", "client-a", { kind: "npm", name: "@client-a/core", version: "1.0.0", content: TGZ });
  lab.publishPackage("wendy", "client-a", { kind: "npm", name: "@client-a/core", version: "1.1.0", content: TGZ });
  const doc = lab.npmPackument("rita", "client-a", "@client-a/core", "https://labyrinth.example");
  assert.equal(doc.name, "@client-a/core");
  assert.equal(doc["dist-tags"].latest, "1.1.0");
  assert.deepEqual(Object.keys(doc.versions).sort(), ["1.0.0", "1.1.0"]);
  assert.equal(doc.versions["1.0.0"].dist.tarball, "https://labyrinth.example/@client-a/core/-/core-1.0.0.tgz");
  assert.match(doc.versions["1.0.0"].dist.integrity, /^sha512-/);
});

test("the packument is refused for an unknown origin and for a package the caller cannot read", () => {
  const { lab } = setup();
  lab.publishPackage("wendy", "client-a", { kind: "npm", name: "@client-a/core", version: "1.0.0", content: TGZ });
  assert.throws(() => lab.npmPackument("rita", "client-a", "@client-a/core", "https://evil.example.com/path"), { code: "invalid" });
  assert.throws(() => lab.npmPackument("rita", "client-a", "@client-a/core", "http://labyrinth.example"), { code: "invalid" });
  assert.throws(() => lab.npmPackument("rita", "client-a", "@client-a/missing", "https://labyrinth.example"), { code: "not_found" });
  assert.throws(() => lab.npmPackument("mallory", "client-a", "@client-a/core", "https://labyrinth.example"));
});

test("the packument is tenant-isolated: another organization's npm package is never returned", () => {
  const { lab } = setup();
  lab.publishPackage("wendy", "client-a", { kind: "npm", name: "@client-a/core", version: "1.0.0", content: TGZ });
  assert.throws(() => lab.npmPackument("alice", "client-b", "@client-a/core", "https://labyrinth.example"), { code: "forbidden" }, "a non-member is refused");
  assert.throws(() => lab.npmPackument("bob", "client-b", "@client-a/core", "https://labyrinth.example"), { code: "not_found" }, "a member of another tenant sees no client-a package");
});
