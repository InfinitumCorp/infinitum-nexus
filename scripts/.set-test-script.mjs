// Set the test script of a package that still uses the POSIX-only find form.
import { readFileSync, writeFileSync } from "node:fs";

const path = process.argv[2];
const dir = process.argv[3] ?? "src";
const parsed = JSON.parse(readFileSync(path, "utf8"));
parsed.scripts.test = `node --test --experimental-strip-types --test-reporter=spec "${dir}/**/*.test.ts"`;
writeFileSync(path, JSON.stringify(parsed, null, 2) + "\n");
console.log(`${path}: ${parsed.scripts.test}`);
