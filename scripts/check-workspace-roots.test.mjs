import { test } from "node:test";
import assert from "node:assert/strict";
import { looseEntries, packagesWithoutManifest } from "./check-workspace-roots.mjs";

test("loose files directly under apps/ or packages/ are reported", () => {
  const tracked = [
    "apps/sp12.txt",
    "apps/veil/package.json",
    "packages/probe-uses.ts",
    "packages/firm/src/index.ts",
    "scripts/brand-sync.mjs",
    "README.md",
  ];
  assert.deepEqual(looseEntries(tracked), ["apps/sp12.txt", "packages/probe-uses.ts"]);
});

test("files inside package directories and outside the roots are fine", () => {
  assert.deepEqual(looseEntries(["apps/veil/src/a.ts", "archive/x/apps/sp8.txt", "docs/packages.md"]), []);
});

test("package directories without a manifest are listed", () => {
  const tracked = ["apps/veil/package.json", "apps/veil/src/a.ts", "apps/cumulus-apple/Sources/x.swift"];
  assert.deepEqual(packagesWithoutManifest(tracked), ["apps/cumulus-apple"]);
});
