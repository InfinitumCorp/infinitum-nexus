import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hrvstUsageEndpoint, labyrinthPageCsp } from "./usage.ts";

test("HRVST endpoint: unset is off; only https ending in /v1/usage is accepted", () => {
  assert.equal(hrvstUsageEndpoint(undefined), undefined);
  assert.equal(hrvstUsageEndpoint("  "), undefined);
  assert.equal(hrvstUsageEndpoint("https://hrvst.test/v1/usage"), "https://hrvst.test/v1/usage");
  assert.equal(hrvstUsageEndpoint("https://hrvst.test/v1/usage//"), "https://hrvst.test/v1/usage");
  for (const bad of ["http://hrvst.test/v1/usage", "https://hrvst.test/v1/other", "https://u:p@hrvst.test/v1/usage", "https://hrvst.test/v1/usage?x=1", "not a url"]) {
    assert.throws(() => hrvstUsageEndpoint(bad), bad);
  }
});

test("CSP adds only the HRVST origin to connect-src", () => {
  assert.match(labyrinthPageCsp(), /connect-src 'self';/);
  assert.match(labyrinthPageCsp("https://hrvst.test/v1/usage"), /connect-src 'self' https:\/\/hrvst.test;/);
});

test("the embedded collector is HRVST's own, unchanged", () => {
  const ours = readFileSync(new URL("../public/hrvst-usage.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(ours, /window\.HRVSTUsage = \{ init \}/);
  assert.match(ours, /call\("\/events", \{ app, events \}/);
  assert.match(ours, /BLOCKED_WORDS/);
});
