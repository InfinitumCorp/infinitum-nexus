// Fails when a tracked JavaScript or TypeScript test file is not run by `pnpm test`.
// `pnpm test` runs the root "pretest" and the "test" script of every workspace package (apps/*, packages/*),
// so a test outside those patterns never runs, here or in CI. Python, Go, Swift and JVM tests are not checked.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/** `**` crosses directories, `*` stays inside one. */
export function globToRegExp(glob) {
  const source = glob
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => ({ "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*" })[part] ?? part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("");
  return new RegExp(`^${source}$`);
}

/** The test paths and globs a script names. `vitest run` finds every test in its package itself. */
export function patterns(script = "") {
  if (/\bvitest run\s*($|&&|;)/.test(script)) return ["**"];
  return script
    .split(/\s+/)
    .map((token) => token.replace(/^["']|["']$/g, "").replace(/^\.\//, ""))
    .filter((token) => TEST_FILE.test(token));
}

/**
 * @param files tracked paths, relative to the repo root
 * @param scripts directory ("" for the root) to the text of the scripts `pnpm test` runs there
 */
export function unwired(files, scripts) {
  const matchers = Object.entries(scripts).flatMap(([dir, script]) =>
    patterns(script).map((pattern) => globToRegExp(dir ? `${dir}/${pattern}` : pattern)),
  );
  return files.filter((file) => TEST_FILE.test(file) && !matchers.some((matcher) => matcher.test(file)));
}

export function repoScripts(root, files) {
  const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8")).scripts ?? {};
  const top = read("package.json");
  const scripts = { "": `${top.pretest ?? ""} ${top.test ?? ""}` };
  for (const path of files) {
    if (/^(apps|packages)\/[^/]+\/package\.json$/.test(path)) scripts[dirname(path)] = read(path).test ?? "";
  }
  return scripts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const missed = unwired(files, repoScripts(root, files));
  if (missed.length) {
    console.error(`Test files that \`pnpm test\` never runs:\n${missed.map((file) => `  ${file}`).join("\n")}`);
    console.error("Add them to the package's \"test\" script, or to the root \"pretest\" for folders outside the workspace.");
    process.exit(1);
  }
  console.log("test wiring: every tracked JS/TS test file is run by pnpm test");
}
