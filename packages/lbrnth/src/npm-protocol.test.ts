import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSemver, latestVersion, npmPackument, parseNpmRequestPath, tarballFileName } from "./npm-protocol.ts";
import type { NpmStoredVersion } from "./npm-protocol.ts";

const v = (version: string, size = 10): NpmStoredVersion => ({
  version, integrity: `sha512-${version.replace(/\W/g, "")}`, size, publishedAt: "2026-12-03T06:00:00.000Z",
});

test("semver precedence follows the spec, prereleases rank below their release", () => {
  assert.ok(compareSemver("1.0.0", "0.9.9") > 0);
  assert.ok(compareSemver("1.2.0", "1.10.0") < 0);
  assert.ok(compareSemver("1.0.0", "1.0.0-rc.1") > 0);
  assert.ok(compareSemver("1.0.0-alpha", "1.0.0-alpha.1") < 0);
  assert.ok(compareSemver("1.0.0-alpha.2", "1.0.0-alpha.10") < 0);
  assert.ok(compareSemver("1.0.0-1", "1.0.0-alpha") < 0);
  assert.equal(compareSemver("2.0.0+build.5", "2.0.0+build.9"), 0);
  assert.throws(() => compareSemver("1.0", "1.0.0"));
});

test("latest is the highest release; prereleases only when no release exists", () => {
  assert.equal(latestVersion([v("1.0.0"), v("1.10.0"), v("1.9.0")]), "1.10.0");
  assert.equal(latestVersion([v("2.0.0-beta.1"), v("1.0.0")]), "1.0.0");
  assert.equal(latestVersion([v("2.0.0-beta.1"), v("2.0.0-beta.2")]), "2.0.0-beta.2");
  assert.equal(latestVersion([]), undefined);
});

test("tarball file names drop the scope, as npm expects", () => {
  assert.equal(tarballFileName("@client-a/core", "1.2.3"), "core-1.2.3.tgz");
  assert.equal(tarballFileName("plain", "0.0.1-rc.1"), "plain-0.0.1-rc.1.tgz");
});

test("packument lists every version with an origin-based tarball URL and the latest tag", () => {
  const doc = npmPackument("@client-a/core", [v("1.0.0", 100), v("1.1.0", 200)], "https://labyrinth.example/");
  assert.equal(doc.name, "@client-a/core");
  assert.equal(doc["dist-tags"].latest, "1.1.0");
  assert.equal(doc.versions["1.0.0"].dist.tarball, "https://labyrinth.example/@client-a/core/-/core-1.0.0.tgz");
  assert.equal(doc.versions["1.1.0"].dist.unpackedSize, 200);
  assert.equal(doc.versions["1.1.0"].dist.integrity, "sha512-110");
  assert.equal(doc.versions["1.1.0"].name, "@client-a/core");
  assert.equal(doc.time["1.0.0"], "2026-12-03T06:00:00.000Z");
});

test("packument never carries a shasum, digest or host other than the configured origin", () => {
  const doc = npmPackument("@client-a/core", [v("1.0.0")], "https://labyrinth.example");
  const text = JSON.stringify(doc);
  assert.doesNotMatch(text, /shasum/);
  assert.doesNotMatch(text, /evil|localhost/);
  assert.match(text, /https:\/\/labyrinth\.example\//);
});

test("a package with no versions has no latest tag", () => {
  const doc = npmPackument("@client-a/empty", [], "https://labyrinth.example");
  assert.deepEqual(doc["dist-tags"], {});
  assert.deepEqual(doc.versions, {});
});

test("invalid package names are refused before any document is built", () => {
  assert.throws(() => npmPackument("UpperCase", [], "https://labyrinth.example"));
  assert.throws(() => npmPackument("@scope/a/b", [], "https://labyrinth.example"));
});

test("request paths map to packuments for plain, scoped and encoded scoped names", () => {
  assert.deepEqual(parseNpmRequestPath("/left-pad"), { kind: "packument", name: "left-pad" });
  assert.deepEqual(parseNpmRequestPath("/@client-a/core"), { kind: "packument", name: "@client-a/core" });
  assert.deepEqual(parseNpmRequestPath("/@client-a%2fcore"), { kind: "packument", name: "@client-a/core" });
  assert.deepEqual(parseNpmRequestPath("/@client-a%2Fcore"), { kind: "packument", name: "@client-a/core" });
});

test("tarball paths map to name and version and must match the file name", () => {
  assert.deepEqual(parseNpmRequestPath("/@client-a/core/-/core-1.2.3.tgz"),
    { kind: "tarball", name: "@client-a/core", version: "1.2.3" });
  assert.deepEqual(parseNpmRequestPath("/@client-a%2fcore/-/core-1.2.3-rc.1.tgz"),
    { kind: "tarball", name: "@client-a/core", version: "1.2.3-rc.1" });
  assert.equal(parseNpmRequestPath("/@client-a/core/-/other-1.2.3.tgz"), null);
  assert.equal(parseNpmRequestPath("/@client-a/core/-/core-1.2.tgz"), null);
  assert.equal(parseNpmRequestPath("/@client-a/core/-/core-1.2.3.zip"), null);
});

test("traversal, empty and malformed paths are not routed", () => {
  assert.equal(parseNpmRequestPath("/"), null);
  assert.equal(parseNpmRequestPath(""), null);
  assert.equal(parseNpmRequestPath("/../secrets"), null);
  assert.equal(parseNpmRequestPath("/@client-a/../../etc"), null);
  assert.equal(parseNpmRequestPath("/%E0%A4%A"), null);
  assert.equal(parseNpmRequestPath("/Upper/Case"), null);
  assert.equal(parseNpmRequestPath("/a/b/c"), null);
});
