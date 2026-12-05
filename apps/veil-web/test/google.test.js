import { test } from "node:test";
import assert from "node:assert/strict";
import { googleRun, googleKey } from "../src/google.js";

const ok = () => Response.json({ choices: [{ message: { content: "hi" } }] });

test("no key: Google is absent", async () => {
  assert.equal(googleKey({}), "");
  assert.equal(await googleRun({}, { messages: [] }, { fetchImpl: () => { throw new Error("no calls"); } }), null);
});

test("uses the auto model and the key as a bearer token", async () => {
  const seen = [];
  const out = await googleRun({ GEMINI_API_KEY: "k" }, { messages: [] }, { fetchImpl: async (u, i) => { seen.push([u, i]); return ok(); } });
  assert.equal(out.choices[0].message.content, "hi");
  assert.equal(JSON.parse(seen[0][1].body).model, "gemini-flash-latest");
  assert.equal(seen[0][1].headers.authorization, "Bearer k");
});

test("429 moves to the next Google model, then falls back (null)", async () => {
  const models = [];
  const out = await googleRun({ GOOGLE_API_KEY: "k2" }, { messages: [] }, {
    now: () => 1_000_000,
    fetchImpl: async (u, i) => { models.push(JSON.parse(i.body).model); return new Response("RESOURCE_EXHAUSTED", { status: 429 }); },
  });
  assert.equal(out, null);
  assert.deepEqual(models, ["gemini-flash-latest", "gemini-flash-lite-latest"]);
});

test("geo-block parks Google for an hour", async () => {
  let t = 5_000_000, calls = 0;
  const fetchImpl = async () => { calls++; return new Response("User location is not supported for the API use.", { status: 400 }); };
  assert.equal(await googleRun({ GEMINI_API_KEY: "k" }, { messages: [] }, { fetchImpl, now: () => t }), null);
  t += 1_000_000;
  assert.equal(await googleRun({ GEMINI_API_KEY: "k" }, { messages: [] }, { fetchImpl, now: () => t }), null);
  assert.equal(calls, 1);
});
