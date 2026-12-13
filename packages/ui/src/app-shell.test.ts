import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../scripts/sync.mjs";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(pkg, "..", "..");
const css = readFileSync(join(pkg, "app-shell.css"), "utf8");
const { copies, barCopies } = JSON.parse(readFileSync(join(pkg, "copies.json"), "utf8")) as { copies: string[]; barCopies: string[] };
const bar = readFileSync(join(pkg, "cumulus-bar.js"), "utf8");

test("uses exactly the RULES palette", () => {
  const hexes = new Set((css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).map((h) => h.toLowerCase()));
  assert.deepEqual([...hexes].sort(), ["#111820", "#52606b", "#d6dce1", "#ffffff"]);
});

test("is black, white and grey only: no colour accents anywhere in the shell", () => {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const channels: number[][] = [];
  for (const m of body.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    channels.push([0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)));
  }
  for (const m of body.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi)) channels.push([m[1], m[2], m[3]].map(Number));
  assert.ok(channels.length > 0);
  for (const [r, g, b] of channels) {
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 28, `chromatic colour rgb(${r}, ${g}, ${b}) in app-shell.css`);
  }
  assert.doesNotMatch(body, /\b(?:hsla?|oklch|oklab|lab|lch)\(/i, "use hex or rgb greys only");
  assert.match(body, /--accent: #111820;/, "the accent is ink");
});

test("has no gradients, shadows or glows", () => {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(body, /gradient\(/);
  assert.doesNotMatch(body, /box-shadow|text-shadow|drop-shadow/);
});

test("headings are weight 400 and the font is the system Helvetica stack", () => {
  assert.match(css, /:where\(h1, h2, h3, h4\) \{ font-weight: 400;/);
  assert.match(css, /--font: 'Helvetica Neue', Helvetica, Arial, sans-serif;/);
  assert.doesNotMatch(css, /@import|@font-face/);
});

test("trademark mark matches the live site", () => {
  assert.match(css, /sup\.tm \{ font-size: \.38em; vertical-align: super; line-height: 0; margin-left: \.08em;/);
});

for (const rel of copies) {
  test(`vendored copy is identical: ${rel}`, () => {
    const path = join(root, rel);
    assert.ok(existsSync(path), `${rel} is missing; run the sync script`);
    assert.equal(readFileSync(path, "utf8"), render(rel, css), `${rel} drifted; run the sync script`);
  });
}

for (const rel of barCopies) {
  test(`vendored Cumulus://ID account bar is identical: ${rel}`, () => {
    const path = join(root, rel);
    assert.ok(existsSync(path), `${rel} is missing; run the sync script`);
    assert.equal(readFileSync(path, "utf8"), bar.replace(/\r\n/g, "\n"), `${rel} drifted; run the sync script`);
  });
}
