import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertAdvisory, dependencyAlerts, DependencyAlertError, lockedPackagesFromPackageLock, rangeContains,
} from "./dependency-alerts.ts";
import type { Advisory } from "./dependency-alerts.ts";

const lodashAdvisory: Advisory = { id: "ADV-1001", packageName: "lodash-demo", vulnerableRange: "<4.17.21", severity: "high", summary: "Prototype pollution", patchedVersion: "4.17.21" };
const rangeAdvisory: Advisory = { id: "ADV-1002", packageName: "parser-demo", vulnerableRange: ">=2.0.0,<2.3.1", severity: "critical", summary: "Remote code execution" };

test("range matching covers each comparator and the boundary versions", () => {
  assert.equal(rangeContains("<4.17.21", "4.17.20"), true);
  assert.equal(rangeContains("<4.17.21", "4.17.21"), false);
  assert.equal(rangeContains("<=1.0.0", "1.0.0"), true);
  assert.equal(rangeContains(">=2.0.0,<2.3.1", "2.0.0"), true);
  assert.equal(rangeContains(">=2.0.0,<2.3.1", "2.3.1"), false);
  assert.equal(rangeContains("=0.0.1", "0.0.1"), true);
  assert.equal(rangeContains(">10.0.0", "9.99.99"), false);
  assert.equal(rangeContains("<10.0.0", "9.99.99"), true, "numeric, not lexical, comparison");
});

test("unsupported ranges and versions fail closed instead of matching nothing", () => {
  for (const bad of ["^1.2.3", "~1.2.0", "1.x", "<1.0.0-beta.1", ">=1.0", "", "*"]) {
    assert.throws(() => rangeContains(bad, "1.0.0"), DependencyAlertError, bad);
  }
  assert.throws(() => rangeContains("<1.0.0", "1.0.0-rc.1"), DependencyAlertError);
  assert.throws(() => assertAdvisory({ ...lodashAdvisory, severity: "severe" as never }), DependencyAlertError);
  assert.throws(() => assertAdvisory({ ...lodashAdvisory, id: "bad id" }), DependencyAlertError);
});

test("alerts list only installed packages inside a vulnerable range, critical first", () => {
  const locked = [
    { name: "lodash-demo", version: "4.17.20" },
    { name: "lodash-demo", version: "4.17.21" },
    { name: "parser-demo", version: "2.2.0" },
    { name: "parser-demo", version: "2.3.1" },
    { name: "unrelated", version: "0.0.1" },
  ];
  const alerts = dependencyAlerts(locked, [lodashAdvisory, rangeAdvisory]);
  assert.deepEqual(alerts.map(a => `${a.severity}:${a.packageName}@${a.installedVersion}`), [
    "critical:parser-demo@2.2.0",
    "high:lodash-demo@4.17.20",
  ]);
  assert.equal(alerts[1]?.patchedVersion, "4.17.21");
  assert.equal(alerts[0]?.patchedVersion, null);
});

test("package-lock parsing keeps registry packages and skips links, git and file sources", () => {
  const json = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { name: "app" },
      "node_modules/lodash-demo": { version: "4.17.20", resolved: "https://registry.npmjs.org/lodash-demo/-/lodash-demo-4.17.20.tgz" },
      "node_modules/@scope/pkg/node_modules/nested": { version: "1.0.0", resolved: "https://registry.npmjs.org/nested/-/nested-1.0.0.tgz" },
      "node_modules/linked": { version: "1.0.0", link: true },
      "node_modules/from-git": { version: "1.0.0", resolved: "git+ssh://example.com/x.git" },
      "packages/workspace": { version: "0.1.0" },
    },
  });
  assert.deepEqual(lockedPackagesFromPackageLock(json), [
    { name: "lodash-demo", version: "4.17.20" },
    { name: "nested", version: "1.0.0" },
  ]);
  assert.throws(() => lockedPackagesFromPackageLock("{not json"), DependencyAlertError);
  assert.throws(() => lockedPackagesFromPackageLock(JSON.stringify({ lockfileVersion: 1, packages: {} })), DependencyAlertError);
});
