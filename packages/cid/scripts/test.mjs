// Cross-platform test runner for @infinitum/cid (replaces the POSIX shell script that
// pnpm ran through cmd.exe on Windows). Same steps as before:
//   1. every src/**/*.test.ts
//   2. cid + social tests against a copied repository
//   3. cid + social tests against a remote repository
//   4. postgres tests when CID_TEST_PG_URL is set
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const flags = ["--test", "--experimental-strip-types"];

function findTests(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...findTests(full));
    else if (name.endsWith(".test.ts")) out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}

function run(files, env = {}) {
  const result = spawnSync(process.execPath, [...flags, ...files], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const all = findTests(join(root, "src"));
if (all.length > 0) run(all);
run(["src/cid.test.ts", "src/social.test.ts"], { CID_TEST_COPYING_REPO: "1" });
run(["src/cid.test.ts", "src/social.test.ts"], { CID_TEST_REMOTE_REPO: "1" });
if (process.env.CID_TEST_PG_URL) {
  run(["src/cid.test.ts", "src/social.test.ts", "src/postgres.test.ts"], { CID_TEST_PG: "1" });
}
