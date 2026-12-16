import assert from "node:assert/strict";
import { test } from "node:test";
import { decode, extract } from "../src/html.js";

const page = "https://site.example.org/page";

test("a name that is not an entity stays as written", () => {
  assert.equal(decode("&constructor; &Constructor; &nosuch; &amp;"), "&constructor; &Constructor; &nosuch; &");
});

test("entities in link addresses are decoded before the links are followed", () => {
  const p = extract(
    `<head><base href="/a&amp;b/"><link rel="canonical" href="/c?x=1&amp;y=2"></head>
     <a href="/s?q=1&amp;page=2">next</a><a href="/s?q=1&#38;page=2">same</a>`,
    page,
  );
  assert.deepEqual(p.links.map((l) => l.href), ["/s?q=1&page=2"]);
  assert.equal(p.canonical, "https://site.example.org/c?x=1&y=2");
  assert.equal(p.base, "https://site.example.org/a&b/");
});

test("meta text is decoded once", () => {
  const p = extract(`<head><meta property="og:title" content="Use &amp;lt; here"><meta name="description" content="A &amp;amp; B"></head>`, page);
  assert.equal(p.title, "Use &lt; here");
  assert.equal(p.description, "A &amp; B");
});
