// Guard: VEIL extension UI stays black, white and grey. Status must be
// conveyed by text and shape, never by hue (no green/amber/red/blue accents).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = ["popup.html", "sidebar.html", "popup.js", "sidebar.js", "brand.css", "firm-suite.css"];

// The canonical Infinitum greys are very slightly cool (e.g. #111820, #52606b),
// so allow a small channel spread. Real accents (#1a7f37, #c62828, #2454dd) are far above it.
const MAX_CHROMA = 28;

function expand(hex) {
  const h = hex.slice(1);
  if (h.length === 3 || h.length === 4) return h.slice(0, 3).split("").map((c) => parseInt(c + c, 16));
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

export function chroma(hex) {
  const rgb = expand(hex);
  return Math.max(...rgb) - Math.min(...rgb);
}

function colours(src) {
  const out = [];
  for (const m of src.matchAll(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g)) out.push(m[0]);
  for (const m of src.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
    out.push("#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join(""));
  }
  return out;
}

test("chroma helper separates greys from accents", () => {
  assert.ok(chroma("#111820") <= MAX_CHROMA);
  assert.ok(chroma("#ffffff") === 0);
  assert.ok(chroma("#fff") === 0);
  for (const accent of ["#1a7f37", "#9a6700", "#c62828", "#2454dd"]) assert.ok(chroma(accent) > MAX_CHROMA, accent);
});

for (const file of FILES) {
  test(`${file} uses only black, white and grey`, () => {
    const src = readFileSync(join(root, file), "utf8")
      // HTML entity references like &#123; and anchor hrefs are not colours.
      .replace(/&#x?[0-9a-fA-F]+;/g, "")
      .replace(/href="#[^"]*"/g, "");
    const bad = [...new Set(colours(src).filter((c) => chroma(c) > MAX_CHROMA))];
    assert.deepEqual(bad, [], `${file} contains accent colours: ${bad.join(", ")}`);
  });
}

for (const file of ["popup.html", "sidebar.html"]) {
  test(`${file} status tokens are greyscale and dots differ by shape`, () => {
    const src = readFileSync(join(root, file), "utf8");
    for (const token of ["good", "warn", "bad"]) {
      const m = src.match(new RegExp(`--${token}:\\s*(#[0-9a-fA-F]{3,8})`));
      assert.ok(m, `--${token} defined in ${file}`);
      assert.ok(chroma(m[1]) <= MAX_CHROMA, `--${token} ${m[1]} is not grey`);
    }
    const blocked = file === "popup.html" ? ".dot.block" : ".dot.bad";
    assert.match(src, new RegExp(`\\${blocked} \\{[^}]*border-radius: 0`), "blocked dot is a square");
  });
}

test("popup shield title exposes a non-colour state", () => {
  const src = readFileSync(join(root, "popup.js"), "utf8");
  assert.match(src, /\$\("shield-title"\)\.dataset\.state =/);
});
