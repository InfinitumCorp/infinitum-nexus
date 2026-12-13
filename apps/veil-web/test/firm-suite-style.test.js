// VEIL restyles the shared FIRM Suite block from its own pages, so firm-suite.css can stay an exact copy
// of packages/firm/suite (its drift test) and a re-sync cannot undo the look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

for (const [name, path] of [["web", "../public/index.html"], ["Android hub", "../../veil-browser-android/src/main/assets/hub/index.html"]]) {
  test(`${name}: VEIL's FIRM Suite overrides load after the shared stylesheet`, () => {
    const html = readFileSync(new URL(path, import.meta.url), "utf8");
    const override = html.indexOf(".firm-suite { --fs-ink-2: #52606b; --fs-line: #d6dce1; border-radius: 16px; }");
    assert.ok(override > html.indexOf('href="firm-suite.css"'), "override missing or before the stylesheet");
    assert.match(html, /\.firm-suite \.fs-btn \{ border-radius: 12px; \}/);
  });
}
