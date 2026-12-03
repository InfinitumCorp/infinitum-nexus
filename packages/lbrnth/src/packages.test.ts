import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PackagePolicyError,
  assertNewVersion,
  assertOwnedNpmNamespace,
  assertSemver,
  integrityDigest,
  packageStorageKey,
  parseGenericName,
  parseNpmName,
  verifyIntegrity,
} from "./packages.ts";

test("npm names: scoped and unscoped forms, lowercase only, with length and character limits", () => {
  assert.deepEqual(parseNpmName("@acme/widget.core"), { scope: "acme", bare: "widget.core" });
  assert.deepEqual(parseNpmName("plain-name"), { scope: null, bare: "plain-name" });
  for (const bad of ["", "Upper", "@acme", "@acme/", "@/x", "@a/b/c", ".hidden", "_under", "a b", "x".repeat(215)]) {
    assert.throws(() => parseNpmName(bad), (e: unknown) => e instanceof PackagePolicyError && e.code === "invalid-name", bad);
  }
});

test("generic names are bounded and lowercase", () => {
  assert.equal(parseGenericName("firmware-2.1_rc"), "firmware-2.1_rc");
  assert.throws(() => parseGenericName("../escape"), PackagePolicyError);
  assert.throws(() => parseGenericName("x".repeat(129)), PackagePolicyError);
});

test("versions must be strict semver", () => {
  for (const good of ["1.0.0", "0.1.0-rc.1", "2.0.0+build.7", "10.20.30-alpha.1+exp.sha"]) assert.doesNotThrow(() => assertSemver(good));
  for (const bad of ["1.0", "01.0.0", "v1.0.0", "1.0.0-", "1.0.0..1"]) {
    assert.throws(() => assertSemver(bad), (e: unknown) => e instanceof PackagePolicyError && e.code === "invalid-version", bad);
  }
});

test("a tenant can publish only under its own npm scope", () => {
  assert.doesNotThrow(() => assertOwnedNpmNamespace("acme", "@acme/tool"));
  assert.throws(() => assertOwnedNpmNamespace("acme", "@other/tool"), (e: unknown) => e instanceof PackagePolicyError && e.code === "namespace-not-owned");
  assert.throws(() => assertOwnedNpmNamespace("acme", "tool"), (e: unknown) => e instanceof PackagePolicyError && e.code === "namespace-not-owned");
});

test("storage keys include the organization, so the same name never collides across tenants", () => {
  const a = packageStorageKey("org_A1", "npm", "@acme/tool", "1.0.0");
  const b = packageStorageKey("org_B2", "npm", "@acme/tool", "1.0.0");
  assert.notEqual(a, b);
  assert.ok(a.startsWith("pkg/org_A1/"));
  assert.throws(() => packageStorageKey("../org", "npm", "x", "1.0.0"), PackagePolicyError);
});

test("published versions are immutable", () => {
  const published = new Set(["1.0.0"]);
  assert.doesNotThrow(() => assertNewVersion(published, "1.0.1"));
  assert.throws(() => assertNewVersion(published, "1.0.0"), (e: unknown) => e instanceof PackagePolicyError && e.code === "version-exists");
});

test("integrity digests are npm-style SHA-512 and detect any byte change", () => {
  const bytes = new TextEncoder().encode("artifact-bytes");
  const digest = integrityDigest(bytes);
  assert.match(digest, /^sha512-[A-Za-z0-9+/]+=*$/);
  assert.equal(verifyIntegrity(bytes, digest), true);
  assert.equal(verifyIntegrity(new TextEncoder().encode("artifact-bytex"), digest), false);
});
