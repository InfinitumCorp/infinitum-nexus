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
  for (const name of ["index.html", "app.js", "style.css", "hrvst-usage.js"] as const) {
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
    for (const [path, type] of [["/labyrinth/assets/app.js", "text/javascript"], ["/labyrinth/assets/style.css", "text/css"], ["/labyrinth/assets/hrvst-usage.js", "text/javascript"]]) {
      const r = await fetch(base + path);
      assert.equal(r.status, 200);
      assert.match(r.headers.get("content-type") ?? "", new RegExp(type));
    }
    assert.equal((await fetch(`${base}/labyrinth/assets/missing.js`)).status, 404);
  } finally { server.close(); }
});

async function servePage(options: Parameters<typeof serveNodeLabyrinthUI>[3]) {
  const server = createServer((req, res) => void serveNodeLabyrinthUI(req, res, "spectre", options));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/labyrinth`);
    return { csp: r.headers.get("content-security-policy") ?? "", html: await r.text() };
  } finally { server.close(); }
}

test("HRVST collection is off without an endpoint: no meta, CSP stays self", async () => {
  const saved = process.env.HRVST_USAGE_ENDPOINT;
  delete process.env.HRVST_USAGE_ENDPOINT;
  try {
    const page = await servePage({});
    assert.doesNotMatch(page.html, /hrvst-usage-endpoint/);
    assert.match(page.csp, /connect-src 'self';/);
    assert.match(page.html, /<script src="\/labyrinth\/assets\/hrvst-usage.js" defer><\/script><script type="module"/);
  } finally { if (saved !== undefined) process.env.HRVST_USAGE_ENDPOINT = saved; }
});

test("a configured HRVST endpoint is named in the page and allowed by connect-src only", async () => {
  const page = await servePage({ hrvstUsageEndpoint: "https://hrvst.test/v1/usage/" });
  assert.match(page.html, /<meta name="hrvst-usage-endpoint" content="https:\/\/hrvst.test\/v1\/usage"><\/head>/);
  assert.match(page.csp, /connect-src 'self' https:\/\/hrvst.test;/);
  assert.match(page.csp, /script-src 'self';/);
  const bad = await servePage({ hrvstUsageEndpoint: "http://hrvst.test/v1/usage" });
  assert.doesNotMatch(bad.html, /hrvst-usage-endpoint/, "a bad endpoint turns collection off, not the page");
  assert.match(bad.csp, /connect-src 'self';/);
});

test("signed out, the page offers Sign in and Create a Cumulus://ID that return to /labyrinth", () => {
  const page = UI_ASSETS["index.html"];
  const href = (id: string) => {
    const m = page.match(new RegExp(`<a id="${id}" href="([^"]+)">([^<]+)</a>`));
    assert.ok(m, `${id} link`);
    return { url: new URL(m[1].replace(/&amp;/g, "&"), "https://host.example"), text: m[2] };
  };
  const signIn = href("cid-signin");
  const create = href("cid-create");
  assert.match(signIn.text, /^Sign in with Cumulus:\/\/ID/);
  assert.match(create.text, /^Create a Cumulus:\/\/ID/);
  for (const { url } of [signIn, create]) {
    // Same origin: the host's own Cumulus://ID sign-in page, never a hard-coded issuer host.
    assert.equal(url.origin, "https://host.example");
    assert.equal(url.pathname, "/");
    assert.equal(url.searchParams.get("next"), "/labyrinth");
  }
  assert.equal(create.url.searchParams.get("create"), "1");
  assert.equal(signIn.url.searchParams.has("create"), false);
});

test("the page links its privacy policy and the in-app Delete account control, and has no app-local login", () => {
  const page = UI_ASSETS["index.html"];
  assert.match(page, /<a id="privacy-link" href="https:\/\/infinitumcorporation\.ai\/privacy-policy"/);
  assert.match(page, /<a id="delete-account" href="https:\/\/id\.cumuluscloud\.app\/account\/delete" target="_blank" rel="noopener noreferrer">Delete account<\/a>/);
  // The only credential entry is Cumulus://ID: no password, PIN or Google/Apple SDK on the page.
  assert.doesNotMatch(page, /type="password"|accounts\.google\.com|appleid\.apple\.com/);
  assert.doesNotMatch(UI_ASSETS["app.js"], /accounts\.google\.com|appleid\.apple\.com|gapi\.|AppleID\.auth/);
  // The ad privacy choices button starts hidden: only the host's UMP report shows it.
  assert.match(page, /<button id="ad-choices"[^>]*hidden>/);
});
