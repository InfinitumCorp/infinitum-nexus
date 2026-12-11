// Report every package.json dependency a branch adds or drops without the lockfile following.
// CI runs this before the frozen install so the failure names the package instead of just pnpm's error.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const base = process.argv[2] ?? "origin/main";
const lock = readFileSync("pnpm-lock.yaml", "utf8");

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
// pnpm-workspace.yaml covers `packages/*` and `apps/*`; a deeper manifest (apps/*/*) installs on its own.
const inWorkspace = (path) => /^(packages|apps)\/[^/]+\/package\.json$/.test(path);
const manifests = git("ls-tree", "-r", "--name-only", "HEAD").split("\n").filter((p) => inWorkspace(p));
// Only the files git knows about that carry dependencies, so a fresh branch cannot dodge the check.
const tracked = git("ls-files", "--", "package.json", "packages/*/package.json", "apps/*/package.json")
  .split("\n")
  .filter(inWorkspace);

const deps = (text) => {
  const parsed = JSON.parse(text);
  return { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
};

const importer = (path) => {
  // The importer key drops the trailing `package.json`.
  const key = path.replace(/\/?package\.json$/, "").replace(/^\.$/, ".");
  const start = lock.indexOf(`\n  ${key}:\n`);
  if (start < 0) return "";
  // An importer block ends at the next two-space key (another app or package); it holds no lines
  // indented by exactly two spaces other than its own header.
  const rest = lock.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z@]/);
  return next < 0 ? rest : rest.slice(0, next + 1);
};

const problems = [];
/** A lockfile key line is `      'name':` (quoted when it has to be) or `      name:`. */
const lists = (block, name) =>
  block.includes(`      '${name}':`) || block.includes(`      ${name}:`);

for (const path of [...new Set([...tracked, ...manifests])]) {
  let now;
  try { now = deps(readFileSync(path, "utf8")); } catch { continue; }
  let was = {};
  try { was = deps(git("show", `${base}:${path}`)); } catch { was = {}; }
  const block = importer(path);
  for (const name of Object.keys(now)) {
    if (lists(block, name)) continue;
    // In the base already: the lockfile lost it, which is a problem whether or not this branch
    // touched the manifest.
    if (was[name]) { problems.push(`${path}: the lockfile dropped ${name} (pnpm install --lockfile-only)`); continue; }
    problems.push(`${path}: added ${name} but the lockfile does not list it (pnpm install --lockfile-only)`);
  }
  for (const name of Object.keys(was)) {
    if (now[name]) continue;
    if (!lists(block, name)) continue;
    problems.push(`${path}: removed ${name} but the lockfile still lists it (pnpm install --lockfile-only)`);
  }
}

if (problems.length) {
  console.error(`The lockfile is out of date with ${base}:`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
console.log(`lockfile importers match ${base}`);
