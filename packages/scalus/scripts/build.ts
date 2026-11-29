/**
 * Emit JavaScript for the SCALVS runtime.
 * Source imports end in .ts so Node can run them directly. The emitted files
 * use .js specifiers, which Node loads from dist/.
 *
 * Types are removed with Node's built-in stripTypeScriptTypes, the same
 * type stripping that `node --experimental-strip-types` applies when the
 * sources run directly. TypeScript 7 is a native compiler and no longer ships
 * the JavaScript API (transpileModule) this script used before; `tsc` still
 * typechecks the sources.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative } from "node:path";

const packageRoot = join(import.meta.dirname, "..");
const srcDir = join(packageRoot, "src");
const outDir = join(packageRoot, "dist");

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(path));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) found.push(path);
  }
  return found;
}

function rewriteSpecifiers(js: string): string {
  return js.replace(/(["'])(\.{1,2}\/[^"']+?)\.ts\1/g, "$1$2.js$1");
}

rmSync(outDir, { recursive: true, force: true });
let failed = false;
let count = 0;

for (const file of sourceFiles(srcDir)) {
  const source = readFileSync(file, "utf8");
  let stripped: string;
  try {
    stripped = stripTypeScriptTypes(source, { mode: "strip" });
  } catch (error) {
    failed = true;
    console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  const js = rewriteSpecifiers(stripped);
  if (/(?:from\s+|import\s*\(\s*)["']\.{1,2}\/[^"']+\.ts["']/.test(js)) {
    failed = true;
    console.error(`${file}: a relative import still ends in .ts`);
    continue;
  }
  const dest = join(outDir, relative(srcDir, file).replace(/\.ts$/, ".js"));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, js);
  count++;
}

if (failed) process.exit(1);
console.log(`built ${count} files into ${outDir}`);
