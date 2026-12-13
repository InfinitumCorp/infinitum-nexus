import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Infinitum product UI is black, white and grey only. These are the Mail client's own styles and
// shell; drive/ (user-chosen slide themes) and the vendored id/ widgets are checked elsewhere.
const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const files = ["app.css", "app-shell.css", "firm-suite.css", "i18n.css", "index.html", "id/button.js"];

function chromatic(text: string): string[] {
  const body = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  for (const m of body.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (Math.max(r, g, b) - Math.min(r, g, b) > 28) found.push(m[0]);
  }
  for (const m of body.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi)) {
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    if (Math.max(r, g, b) - Math.min(r, g, b) > 28) found.push(m[0]);
  }
  return found;
}

test("the chromatic detector flags colour and passes greys", () => {
  assert.deepEqual(chromatic("a{color:#1a7f37;background:#c62828;border:#2454dd}"), ["#1a7f37", "#c62828", "#2454dd"]);
  assert.deepEqual(chromatic("a{color:#111820;background:#fff;border:rgba(17, 24, 32, .04)}"), []);
  assert.deepEqual(chromatic("/* #ff0000 in a comment */ a{color:rgb(200, 10, 10)}"), ["rgb(200, 10, 10"]);
});

for (const file of files) {
  test(`${file} is black, white and grey only`, () => {
    assert.deepEqual(chromatic(readFileSync(join(pub, file), "utf8")), [], `${file} has colour accents`);
  });
}

test("status tokens are grey and status text is told apart by weight, not hue", () => {
  const css = readFileSync(join(pub, "app.css"), "utf8");
  assert.match(css, /--good: var\(--ink\);/);
  assert.match(css, /--bad: var\(--ink\);/);
  assert.match(css, /\.danger \{[^}]*font-weight: 700;/);
  assert.match(css, /\.error \{[^}]*font-weight: 700;/);
});

test("status messages in the client carry a text cue", () => {
  const js = readFileSync(join(pub, "app.js"), "utf8");
  assert.match(js, /"not delivered"/);
  assert.match(js, /Delete forever/);
  assert.match(js, /Cumulus Tunnel · sealed/);
});

test("the Sign in with Cumulus://ID button marks errors by weight and keeps a grey focus ring", () => {
  const js = readFileSync(join(pub, "id", "button.js"), "utf8");
  assert.match(js, /\.cid-btn:hover,\.cid-btn:focus-visible\{outline:2px solid #111820;/);
  assert.match(js, /\.cid-err\{color:#111820;font-weight:700;/);
  assert.match(js, /role", "alert"/);
});
