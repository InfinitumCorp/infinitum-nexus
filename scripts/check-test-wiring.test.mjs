import { test } from "node:test";
import assert from "node:assert/strict";
import { globToRegExp, patterns, unwired } from "./check-test-wiring.mjs";

test("** crosses directories, * stays inside one", () => {
  const deep = globToRegExp("src/**/*.test.ts");
  assert.ok(deep.test("src/a.test.ts"));
  assert.ok(deep.test("src/server/a.test.ts"));
  assert.ok(!deep.test("scripts/a.test.ts"));
  assert.ok(!globToRegExp("src/*.test.ts").test("src/server/a.test.ts"));
});

test("patterns reads quoted globs, bare files and vitest", () => {
  assert.deepEqual(patterns('node --test "src/**/*.test.ts" scripts/live-ui.test.mjs'), ["src/**/*.test.ts", "scripts/live-ui.test.mjs"]);
  assert.deepEqual(patterns("vitest run"), ["**"]);
  assert.deepEqual(patterns("tsc -p . --noEmit"), []);
});

test("a package without a test script, or a folder no pattern reaches, is reported", () => {
  const files = ["apps/a/src/x.test.ts", "apps/b/src/y.test.ts", "apps/a/mirror/z.test.mjs", "apps/a/src/x.ts"];
  assert.deepEqual(unwired(files, { "": "", "apps/a": "node --test src/*.test.ts", "apps/b": "" }), [
    "apps/b/src/y.test.ts",
    "apps/a/mirror/z.test.mjs",
  ]);
  assert.deepEqual(unwired(files, { "": 'node --test "apps/*/mirror/*.test.mjs"', "apps/a": "vitest run", "apps/b": "node --test src/y.test.ts" }), []);
});
