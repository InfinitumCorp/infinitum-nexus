import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverWorkflows, resolveRunnerLabels, rollupRequiredChecks } from "./ci.ts";

test("discovers both workflow directories and lets .labyrinth shadow a same-named .github file", () => {
  const result = discoverWorkflows([
    ".github/workflows/ci.yml",
    ".github/workflows/deploy.yaml",
    ".labyrinth/workflows/ci.yml",
    "src/index.ts",
    ".github/workflows/README.md",
  ]);
  assert.deepEqual(result.workflows.map(w => [w.path, w.source]), [
    [".github/workflows/deploy.yaml", "github"],
    [".labyrinth/workflows/ci.yml", "labyrinth"],
  ]);
  assert.deepEqual(result.shadowed, [".github/workflows/ci.yml"]);
  assert.deepEqual(result.rejected, [{ path: ".github/workflows/README.md", reason: "not-yaml" }]);
});

test("rejects traversal, absolute and Windows-style paths", () => {
  const result = discoverWorkflows([
    ".labyrinth/workflows/../../secrets.yml",
    "/.labyrinth/workflows/a.yml",
    ".labyrinth\\workflows\\b.yml",
    "C:/.github/workflows/c.yml",
    ".labyrinth/workflows//d.yml",
  ]);
  assert.deepEqual(result.workflows, []);
  assert.deepEqual(result.rejected.map(r => r.reason), ["unsafe-path", "unsafe-path", "unsafe-path", "unsafe-path", "unsafe-path"]);
});

test("a yaml file outside a workflow directory is reported, not discovered", () => {
  const result = discoverWorkflows([".github/config/ci.yml", "docs/.labyrinth/notes.yml"]);
  assert.deepEqual(result.workflows, []);
  assert.deepEqual(result.rejected, [
    { path: ".github/config/ci.yml", reason: "outside-workflow-dir" },
    { path: "docs/.labyrinth/notes.yml", reason: "outside-workflow-dir" },
  ]);
});

test("runs-on uses the CI_RUNNER variable and falls back to ubuntu-latest", () => {
  const expr = "${{ vars.CI_RUNNER || 'ubuntu-latest' }}";
  assert.deepEqual(resolveRunnerLabels(expr, {}), ["ubuntu-latest"]);
  assert.deepEqual(resolveRunnerLabels(expr, { CI_RUNNER: "  " }), ["ubuntu-latest"]);
  assert.deepEqual(resolveRunnerLabels(expr, { CI_RUNNER: "infinitum-ci" }), ["infinitum-ci"]);
  assert.deepEqual(resolveRunnerLabels(["self-hosted", "linux", "x64", "infinitum-ci"], {}), ["self-hosted", "linux", "x64", "infinitum-ci"]);
});

test("unknown runs-on expressions fail closed", () => {
  assert.throws(() => resolveRunnerLabels("${{ github.event.inputs.runner }}", {}), /unsupported runs-on expression/);
  assert.throws(() => resolveRunnerLabels("${{ vars.A || 'x' }}-${{ vars.B }}", {}), /unsupported runs-on expression/);
});

test("required checks: missing is pending, failure dominates, latest status per context wins", () => {
  const required = ["test", "lint"];
  assert.equal(rollupRequiredChecks([], required), "pending");
  assert.equal(rollupRequiredChecks([{ context: "test", state: "success" }], required), "pending");
  assert.equal(
    rollupRequiredChecks(
      [
        { context: "test", state: "failure" },
        { context: "test", state: "success" },
        { context: "lint", state: "success" },
      ],
      required,
    ),
    "success",
  );
  assert.equal(
    rollupRequiredChecks(
      [
        { context: "lint", state: "error" },
        { context: "test", state: "pending" },
      ],
      required,
    ),
    "failure",
  );
});

test("non-required contexts never block the rollup", () => {
  assert.equal(
    rollupRequiredChecks(
      [
        { context: "test", state: "success" },
        { context: "optional-bench", state: "failure" },
      ],
      ["test"],
    ),
    "success",
  );
  assert.equal(rollupRequiredChecks([], []), "success");
});
