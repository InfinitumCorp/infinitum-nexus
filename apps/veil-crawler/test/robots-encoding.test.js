import assert from "node:assert/strict";
import { test } from "node:test";
import { isAllowed, parseRobots } from "../src/robots.js";
import { robotsPath } from "../src/url.js";

const robots = (...lines) => parseRobots(["User-agent: *", ...lines].join("\n"));
const allowed = (r, url) => isAllowed(r, robotsPath(new URL(url, "https://site.org/").toString()));

test("a rule written in plain characters covers the percent-encoded URL", () => {
  const r = robots("Disallow: /café/", "Disallow: /my files/", "Disallow: /s?q=it's");
  assert.equal(allowed(r, "/café/menu"), false);
  assert.equal(allowed(r, "/caf%c3%a9/menu"), false);
  assert.equal(allowed(r, "/my files/a"), false);
  assert.equal(allowed(r, "/s?q=it's"), false);
  assert.equal(allowed(r, "/cafe/menu"), true);
});

test("an encoded rule covers the same path however its escapes are written", () => {
  const r = robots("Disallow: /caf%c3%a9", "Disallow: /%7Ejoe/", "Disallow: /docs/");
  assert.equal(allowed(r, "/café"), false);
  assert.equal(allowed(r, "/~joe/x"), false);
  assert.equal(allowed(r, "/%64ocs/x"), false);
});

test("an encoded slash is not a path separator", () => {
  const r = robots("Disallow: /a/b");
  assert.equal(allowed(r, "/a%2Fb"), true);
});

test("the longest rule is judged on the normalised form", () => {
  const r = robots("Disallow: /x/é", "Allow: /x/%C3%A9");
  assert.equal(allowed(r, "/x/é"), true);
});
