// The start page search box (public/app.js): Google in every VEIL app, VEIL's own results on the web.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const WEB = new URL("../public/app.js", import.meta.url);
const HUB = new URL("../../veil-browser-android/src/main/assets/hub/app.js", import.meta.url);

/** Runs app.js with a stub page and types `q` + Enter in the search box. Returns where it went. */
function search(file, { protocol = "https:", userAgent }, q) {
  const handlers = {};
  const el = () => ({
    hidden: false, textContent: "", title: "", href: "", value: "",
    addEventListener(type, fn) { (handlers[this.id] ||= {})[type] = fn; },
    setAttribute() {}, removeAttribute() {}, contains() { return false; }, scrollIntoView() {},
  });
  const nodes = {};
  const document = {
    getElementById(id) { return (nodes[id] ||= Object.assign(el(), { id })); },
    querySelectorAll() { return []; },
    addEventListener() {},
  };
  const location = { protocol, href: "https://infinitumveil.app/start/" };
  const window = { VEIL_TRACKERS: ["utm_source"] };
  vm.runInNewContext(readFileSync(file, "utf8"), { window, document, location, navigator: { userAgent }, URL });
  document.getElementById("omni").value = q;
  handlers.omni.keydown({ key: "Enter" });
  return location.href;
}

const MAC_VEIL = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) InfinitumShell/veil";
const ANDROID_VEIL = "Mozilla/5.0 (Linux; Android 15; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36";
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

for (const [name, file] of [["web", WEB], ["Android hub", HUB]]) {
  test(`${name}: VEIL for Mac/iPhone searches Google, in VEIL`, () => {
    assert.equal(search(file, { userAgent: MAC_VEIL }, "tor browser"), "https://www.google.com/search?q=tor%20browser");
  });

  test(`${name}: VEIL for Android searches Google, in VEIL`, () => {
    assert.equal(search(file, { protocol: "file:", userAgent: ANDROID_VEIL }, "onion services"), "https://www.google.com/search?q=onion%20services");
  });

  test(`${name}: a plain browser keeps the search in VEIL's own results page`, () => {
    assert.equal(search(file, { userAgent: DESKTOP }, "privacy"), "search.html?q=privacy");
  });

  test(`${name}: other Infinitum apps (VEIL VPN) are not the VEIL browser`, () => {
    assert.equal(search(file, { userAgent: DESKTOP + " InfinitumShell/veil-vpn" }, "x"), "search.html?q=x");
  });

  test(`${name}: an address opens directly, trackers removed`, () => {
    assert.equal(search(file, { userAgent: MAC_VEIL }, "https://example.com/?utm_source=a&b=1"), "https://example.com/?b=1");
  });
}
