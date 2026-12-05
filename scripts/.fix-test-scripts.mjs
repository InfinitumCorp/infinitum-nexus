// Swap the POSIX-only `$(find …)` test scripts for a node discovery that works on Windows too.
// One-off maintenance script: prints each file it rewrites.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const roots = ["packages", "apps"];
const simple = (dir) => `node --test --experimental-strip-types --test-reporter=spec "${dir}/**/*.test.ts"`;
const cid =
  `node --test --experimental-strip-types --test-reporter=spec "src/**/*.test.ts" && ` +
  `CID_TEST_COPYING_REPO=1 node --test --experimental-strip-types src/cid.test.ts src/social.test.ts && ` +
  `CID_TEST_REMOTE_REPO=1 node --test --experimental-strip-types src/cid.test.ts src/social.test.ts && ` +
  `if [ -n "$CID_TEST_PG_URL" ]; then CID_TEST_PG=1 node --test --experimental-strip-types src/cid.test.ts src/social.test.ts src/postgres.test.ts; fi`;

let changed = 0;
for (const root of roots) {
  for (const name of readdirSync(root)) {
    const path = join(root, name, "package.json");
    let text;
    try { text = readFileSync(path, "utf8"); } catch { continue; }
    const parsed = JSON.parse(text);
    const test = parsed.scripts?.test;
    if (!test || !test.includes("$(find")) continue;
    // Keep everything before the find expansion; swap in the glob form for the same directory.
    const dir = /find ([a-z]+) /.exec(test)?.[1] ?? "src";
    parsed.scripts.test = name === "cid" && root === "packages" ? cid : simple(dir);
    writeFileSync(path, JSON.stringify(parsed, null, 2) + "\n");
    console.log(`${path}: ${parsed.scripts.test}`);
    changed++;
  }
}
console.log(`\n${changed} file(s) rewritten`);
