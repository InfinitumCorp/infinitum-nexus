// Product UI must stay black, white and grey (no blue/green/red/amber accents). This check scans every
// tracked HTML/CSS file under apps/ and packages/ and fails the root `test` run when a coloured value appears.
// It is a ratchet: files that still carry legacy accents are pinned in greyscale-baseline.json with the
// exact colours they hold today. A new accent anywhere fails; a baseline entry that is no longer present
// also fails, so the baseline can only shrink once a file has been greyed.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Canonical Infinitum greys are slightly cool (e.g. #111820, #52606b), so allow a small channel spread.
export const MAX_CHROMA = 28;
const UI_FILE = /^(apps|packages)\/.+\.(html|css)$/;

function expand(hex) {
  const h = hex.slice(1);
  if (h.length === 3 || h.length === 4) return h.slice(0, 3).split("").map((c) => parseInt(c + c, 16));
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

/** Max minus min RGB channel: 0 for pure greys, large for saturated colours. */
export function chroma(hex) {
  const rgb = expand(hex);
  return Math.max(...rgb) - Math.min(...rgb);
}

/** Lower-cased #rrggbb / #rgb colours found in a source string, excluding entities and fragment links. */
export function colours(src) {
  const clean = src.replace(/&#x?[0-9a-fA-F]+;/g, "").replace(/href="#[^"]*"/g, "");
  const out = [];
  for (const m of clean.matchAll(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g)) out.push(m[0].toLowerCase());
  for (const m of clean.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
    out.push("#" + [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join(""));
  }
  return out;
}

/** Sorted unique accent colours in `src`. */
export function accents(src) {
  return [...new Set(colours(src).filter((c) => chroma(c) > MAX_CHROMA))].sort();
}

/**
 * Compare found accents ({file: [colours]}) to the baseline. Returns human-readable problems:
 * new accents (not pinned) and stale baseline entries (pinned but gone).
 */
export function compare(found, baseline) {
  const problems = [];
  for (const [file, list] of Object.entries(found)) {
    const allowed = new Set(baseline[file] ?? []);
    const extra = list.filter((c) => !allowed.has(c));
    if (extra.length) problems.push(`${file}: accent colour(s) ${extra.join(", ")} - use black/white/grey with text or shape cues`);
  }
  for (const [file, list] of Object.entries(baseline)) {
    const have = new Set(found[file] ?? []);
    const gone = list.filter((c) => !have.has(c));
    if (gone.length) problems.push(`${file}: baseline lists ${gone.join(", ")} but it is gone - remove it from scripts/greyscale-baseline.json`);
  }
  return problems;
}

export function scan(repoRoot, tracked) {
  const found = {};
  for (const f of tracked.filter((p) => UI_FILE.test(p) && !p.includes("/node_modules/"))) {
    const list = accents(readFileSync(join(repoRoot, f), "utf8"));
    if (list.length) found[f] = list;
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const tracked = execFileSync("git", ["ls-files", "-z", "apps", "packages"], { cwd: repoRoot, encoding: "utf8" }).split("\0").filter(Boolean);
  if (process.argv.includes("--print")) {
    console.log(JSON.stringify(scan(repoRoot, tracked), null, 2));
    process.exit(0);
  }
  const baseline = JSON.parse(readFileSync(join(repoRoot, "scripts/greyscale-baseline.json"), "utf8")).files;
  const problems = compare(scan(repoRoot, tracked), baseline);
  if (problems.length) {
    console.error("greyscale check failed:\n  " + problems.join("\n  "));
    process.exit(1);
  }
  console.log(`greyscale check OK (${Object.keys(baseline).length} legacy file(s) pinned)`);
}
