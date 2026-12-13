// `apps/*` and `packages/*` are pnpm workspace globs: every tracked entry directly under them must be a
// package directory. Loose files there (captured test logs, probe scripts) are never built or tested,
// so they rot silently; this check fails the root `test` run when one is committed.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOTS = ["apps", "packages"];

/** Paths in `tracked` that sit directly in a workspace root instead of inside a package directory. */
export function looseEntries(tracked) {
  return tracked.filter((p) => {
    const parts = p.split("/");
    return parts.length === 2 && ROOTS.includes(parts[0]) && parts[1] !== "";
  });
}

/** Package directories in `tracked` that carry no package.json, so pnpm silently skips them. */
export function packagesWithoutManifest(tracked) {
  const dirs = new Set();
  const manifests = new Set();
  for (const p of tracked) {
    const parts = p.split("/");
    if (parts.length < 3 || !ROOTS.includes(parts[0])) continue;
    const dir = `${parts[0]}/${parts[1]}`;
    dirs.add(dir);
    if (parts.length === 3 && parts[2] === "package.json") manifests.add(dir);
  }
  return [...dirs].filter((d) => !manifests.has(d)).sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tracked = execFileSync("git", ["ls-files", "--", ...ROOTS], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const loose = looseEntries(tracked);
  if (loose.length) {
    console.error("Loose files at a workspace root (move them into a package or archive/):");
    for (const p of loose) console.error(`  ${p}`);
    process.exit(1);
  }
  const bare = packagesWithoutManifest(tracked);
  if (bare.length) console.warn(`note: no package.json (pnpm skips these): ${bare.join(", ")}`);
  console.log(`workspace roots clean (${ROOTS.join(", ")})`);
}
