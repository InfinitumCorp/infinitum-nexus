import { test } from "node:test";
import assert from "node:assert/strict";
import { accents, chroma, colours, compare, MAX_CHROMA } from "./check-greyscale.mjs";

test("chroma separates Infinitum greys from accents", () => {
  for (const g of ["#000", "#fff", "#111820", "#52606b", "#f4f6f8"]) assert.ok(chroma(g) <= MAX_CHROMA, g);
  for (const a of ["#2454dd", "#1a7f37", "#c62828", "#9a6700", "#14f195"]) assert.ok(chroma(a) > MAX_CHROMA, a);
});

test("colours reads hex and rgb()/rgba(), ignoring entities and fragment links", () => {
  const src = 'a{color:#ABC;background:rgba(36, 84, 221, .5)} <a href="#c62828">x</a> &#x2192;';
  assert.deepEqual(colours(src), ["#abc", "#2454dd"]);
});

test("accents returns sorted unique coloured values only", () => {
  assert.deepEqual(accents(".a{color:#C62828}.b{color:#111820}.c{color:#c62828}.d{color:#2454dd}"), ["#2454dd", "#c62828"]);
});

test("compare flags new accents, accepts pinned ones and flags stale pins", () => {
  const baseline = { "apps/x/a.css": ["#c62828"], "apps/y/b.css": ["#1a7f37"] };
  const found = { "apps/x/a.css": ["#c62828"], "apps/z/new.css": ["#2454dd"] };
  const problems = compare(found, baseline);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /apps\/z\/new\.css: accent colour\(s\) #2454dd/);
  assert.match(problems[1], /apps\/y\/b\.css: baseline lists #1a7f37 but it is gone/);
  assert.deepEqual(compare({ "apps/x/a.css": ["#c62828"] }, { "apps/x/a.css": ["#c62828"] }), []);
});

test("a new accent in an already-pinned file still fails", () => {
  const problems = compare({ "apps/x/a.css": ["#c62828", "#0000ff"] }, { "apps/x/a.css": ["#c62828"] });
  assert.deepEqual(problems.length, 1);
  assert.match(problems[0], /#0000ff/);
});

test("scan covers apps/ and packages/ HTML/CSS and skips other files and node_modules", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { scan } = await import("./check-greyscale.mjs");
  const root = mkdtempSync(join(tmpdir(), "greyscale-"));
  try {
    const files = {
      "apps/a/public/app.css": ".x{color:#2454dd}",
      "packages/p/public/style.css": ".y{color:#c62828;background:#111820}",
      "packages/p/public/grey.css": ".z{color:#52606b}",
      "packages/p/src/colours.ts": "const c = '#2454dd';",
      "packages/p/node_modules/dep/x.css": ".n{color:#00ff00}",
      "docs/spec.html": "<p style=\"color:#2454dd\">x</p>",
    };
    for (const [f, body] of Object.entries(files)) {
      mkdirSync(join(root, f, ".."), { recursive: true });
      writeFileSync(join(root, f), body);
    }
    assert.deepEqual(scan(root, Object.keys(files)), {
      "apps/a/public/app.css": ["#2454dd"],
      "packages/p/public/style.css": ["#c62828"],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
