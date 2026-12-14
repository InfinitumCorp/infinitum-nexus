import { test } from "node:test";
import assert from "node:assert/strict";
import { bestPassage, pageText } from "../src/answer.js";
import worker from "../src/worker.js";

/** Runs `fn` and fails if it took longer than a Worker could afford. */
function quickly(fn) {
  const start = Date.now();
  const out = fn();
  assert.ok(Date.now() - start < 2000, `took ${Date.now() - start} ms`);
  return out;
}

test("a page of unclosed markup is read in linear time", () => {
  for (const piece of ["<!--", "<script ", "<nav>", "<article>", "<article ", "<main", "<", "< ", "<a", "</p ", "&"]) {
    const html = piece.repeat(Math.ceil(600_000 / piece.length));
    quickly(() => pageText(html));
  }
  quickly(() => pageText("<article ".repeat(60_000) + ">"));
  quickly(() => pageText("< ".repeat(300_000) + ">"));
});

test("one huge paragraph followed by many small ones is scored once each", () => {
  const text = "alpha ".repeat(50_000) + "\n" + ("x".repeat(31) + "\n").repeat(10_000);
  assert.ok(quickly(() => bestPassage(text, "alpha")).startsWith("alpha"));
});

test("markup is still stripped as a reader would expect", () => {
  assert.equal(pageText("a<!-- hidden <p> -->b"), "a b");
  assert.equal(pageText("shown <!-- never closed <p>hidden</p>"), "shown");
  assert.equal(pageText("<script>if (a) x = '<!--';</script>kept"), "kept");
  assert.equal(pageText('<NAV class="x">menu</NAV ><p>one</p><p>two<br/>three</p>'), "one\ntwo\nthree");
  assert.equal(pageText("1 < 2 and 3 > 2"), "1 < 2 and 3 > 2");
  assert.equal(pageText("<header-bar>title</header-bar>"), "title");
  assert.equal(pageText("<select>left open <b>text</b>"), "left open text");
});

test("an oversized request is refused before any search runs", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("{}", { status: 500 }); };
  try {
    for (const path of ["/api/search", "/api/ask"]) {
      const res = await worker.fetch(new Request("https://infinitumveil.app" + path, {
        method: "POST",
        body: JSON.stringify({ q: "tor", pad: "x".repeat(200_000) }),
      }), {});
      assert.equal(res.status, 413, path);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a full three-turn follow-up still fits", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  try {
    const history = Array.from({ length: 3 }, () => ({ q: "я".repeat(400), a: "я".repeat(8000) }));
    const res = await worker.fetch(new Request("https://infinitumveil.app/api/ask", {
      method: "POST",
      body: JSON.stringify({ q: "tor", history }),
    }), {});
    assert.equal(res.status, 200);
    assert.match(await res.text(), /"type":"done"/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
