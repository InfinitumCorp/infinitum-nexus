import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = fileURLToPath(new URL("..", import.meta.url));
const dist = join(pkg, "../../third_party/inf512-v1/dist/src");

test("the committed dist/ is exactly what the vendored sources compile to", () => {
  const out = mkdtempSync(join(tmpdir(), "inf512-dist-"));
  try {
    execFileSync(process.execPath, [join(pkg, "node_modules/typescript/bin/tsc"), "-p", join(pkg, "tsconfig.vendor.json"), "--outDir", out]);
    assert.deepEqual(readdirSync(dist).sort(), readdirSync(out).sort());
    // A CRLF checkout must not read as drift.
    const lf = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    for (const file of readdirSync(out)) {
      assert.equal(lf(join(dist, file)), lf(join(out, file)), `dist/src/${file} is stale — run pnpm --filter @infinitum/inf512 build:vendor`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
