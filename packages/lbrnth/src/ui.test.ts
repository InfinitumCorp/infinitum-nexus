import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { serveNodeLabyrinthUI } from "./ui.ts";
import { UI_ASSETS } from "./ui-assets.generated.ts";
import { uiAssetsModule } from "./ui-assets-source.ts";

const lf = (s: string) => s.replace(/\r\n/g, "\n");

test("embedded Labyrinth page matches public/ (run scripts/ui-assets.ts if this fails)", () => {
  assert.equal(lf(readFileSync(new URL("./ui-assets.generated.ts", import.meta.url), "utf8")), uiAssetsModule());
  for (const name of ["index.html", "app.js", "style.css"] as const) {
    assert.equal(UI_ASSETS[name], lf(readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8")));
  }
});

test("the page is served from memory, so it works on Workers without a filesystem", async () => {
  assert.equal(/node:fs/.test(readFileSync(new URL("./ui.ts", import.meta.url), "utf8")), false);
  const server = createServer((req, res) => void serveNodeLabyrinthUI(req, res, "cumulus-mail"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const page = await fetch(`${base}/labyrinth`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /data-product="cumulus-mail"/);
    for (const [path, type] of [["/labyrinth/assets/app.js", "text/javascript"], ["/labyrinth/assets/style.css", "text/css"]]) {
      const r = await fetch(base + path);
      assert.equal(r.status, 200);
      assert.match(r.headers.get("content-type") ?? "", new RegExp(type));
    }
    assert.equal((await fetch(`${base}/labyrinth/assets/missing.js`)).status, 404);
  } finally { server.close(); }
});

// Infinitum product UI is black, white and grey only: no hex or rgb() colour whose channels spread
// more than a near-grey tint (28/255).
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
  assert.deepEqual(chromatic("a{color:#2454dd;background:#c62828}"), ["#2454dd", "#c62828"]);
  assert.deepEqual(chromatic("a{color:#111820;background:#fff;border:#d6dce1;fill:#52606b}"), []);
  assert.deepEqual(chromatic("/* #ff0000 */ a{color:rgb(200, 10, 10)}"), ["rgb(200, 10, 10"]);
});

test("the Labyrinth page is black, white and grey only", () => {
  for (const name of ["index.html", "app.js", "style.css"] as const) {
    assert.deepEqual(chromatic(UI_ASSETS[name]), [], `${name} has colour accents`);
  }
});

test("Labyrinth hover and current states stay visible without a colour accent", () => {
  const css = UI_ASSETS["style.css"];
  assert.match(css, /--accent:#111820;/);
  assert.match(css, /button:hover\{background:var\(--muted\);border-color:var\(--muted\)\}/);
  assert.match(css, /\.history-link:hover\{[^}]*text-decoration:underline/);
  assert.match(css, /\[aria-current=true\]\{[^}]*font-weight:600/);
});
