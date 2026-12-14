/** Pages and robots.txt files are written by strangers: reading them must stay fast and never stick. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { openD1 } from "./d1.js";
import { crawlOnce } from "../src/crawl.js";
import { isAllowed } from "../src/robots.js";
import { extract } from "../src/html.js";

/** Runs code in a thread, so that a runaway match fails the test instead of hanging it. */
function within(ms, code) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`));
    const timer = setTimeout(() => { worker.terminate(); reject(new Error(`still running after ${ms} ms`)); }, ms);
    worker.on("error", (e) => { clearTimeout(timer); reject(e); });
    worker.on("exit", (status) => { clearTimeout(timer); status === 0 ? resolve() : reject(new Error(`exit ${status}`)); });
  });
}

const source = (file) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);

test("a robots.txt rule full of wildcards is matched quickly", async () => {
  await within(5000, `
    import { isAllowed, parseRobots } from ${source("robots.js")};
    isAllowed({ rules: [{ allow: false, path: "*a".repeat(200) + "b" }] }, "/" + "a".repeat(511));
    parseRobots("#".repeat(200000) + "\\u2028");
    parseRobots("a:" + " ".repeat(200000) + "x\\u2028y");
  `);
});

test("wildcard rules still match as RFC 9309 says", () => {
  const blocks = (rule, path) => !isAllowed({ rules: [{ allow: false, path: rule }] }, path);
  assert.equal(blocks("/a*/c", "/abc/c/d"), true);
  assert.equal(blocks("/a*b*c", "/a-c-b"), false);
  assert.equal(blocks("/*.php$", "/x.php.php"), true);
  assert.equal(blocks("/*.php$", "/x.php?q"), false);
  assert.equal(blocks("/ab*ab$", "/ab"), false);
  assert.equal(blocks("/exact$", "/exact"), true);
  assert.equal(blocks("/exact$", "/exactly"), false);
});

test("a 2 MB page of unclosed markup is read in seconds", async () => {
  await within(20000, `
    import { extract } from ${source("html.js")};
    for (const unit of ["<!--", "<script ", "<script>", "<nav>", "<meta ", "<head>", "<html ", "<title>", "<a ", "<", "</nav "]) {
      extract(unit.repeat(Math.ceil((2 * 1024 * 1024) / unit.length)), "https://a.example.org/");
    }
  `);
});

test("comments, scripts and unfinished tags stay out of the text and links", () => {
  const p = extract(`<p>one</p><!-- <a href="/c">c</a> --><script>var a = "<a href='/s'>s</a><!--";</script>
    <noscript><img src="https://doubleclick.net/p.gif">hidden</noscript><p>2 < 3</p><nav>menu</p><a href="/kept">two</a><a href="/cut"`,
    "https://site.example.org/");
  assert.equal(p.text, "one 2 < 3 menu two");
  assert.deepEqual(p.links.map((l) => l.href), ["/kept"]);
  assert.equal(p.trackers, 1);
});

test("a page whose body fails to download leaves the queue", async () => {
  const db = openD1();
  const url = "https://stall.example.org/";
  await db.batch([
    db.prepare("INSERT INTO hosts (host) VALUES (?)").bind("stall.example.org"),
    db.prepare("INSERT INTO frontier (url, host, depth, added_at) VALUES (?, ?, 0, 0)").bind(url, "stall.example.org"),
  ]);
  const fetch = async (u) => {
    if (String(u).endsWith("/robots.txt")) return new Response("", { status: 404 });
    const body = new ReadableStream({ pull(c) { c.error(new Error("reset")); } });
    return new Response(body, { headers: { "content-type": "text/html" } });
  };
  assert.equal((await crawlOnce(db, { now: 0, fetch, seed: false })).error, 1);
  assert.equal((await db.prepare("SELECT state FROM frontier WHERE url = ?").bind(url).first()).state, 2);
  assert.equal((await db.prepare("SELECT errors FROM hosts").first()).errors, 1);
});
