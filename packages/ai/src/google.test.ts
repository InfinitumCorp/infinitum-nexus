import { test } from "node:test";
import assert from "node:assert/strict";
import { rankModels, googleProvider } from "./google.ts";
import { createRouter } from "./router.ts";
import { providersFromEnv } from "./env.ts";

const LIST = {
  models: [
    "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-pro-preview", "gemini-3-flash-preview",
    "gemini-2.5-flash-preview-tts", "gemini-embedding-001", "gemini-2.5-flash-image", "gemini-live-2.5-flash",
    "gemma-4-31b-it", "gemma-4-26b-a4b-it", "gemma-3-27b-it", "gemini-robotics-er-1.5", "gemini-2.5-computer-use-preview",
  ].map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ["generateContent"] })).concat([
    { name: "models/text-embedding", supportedGenerationMethods: ["embedContent"] },
  ]),
};
const ok = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: "stop" }], usage: {} });

test("ranks smart and fast tiers, dropping non-chat models", () => {
  const r = rankModels(LIST.models.map((m) => m.name.slice(7)));
  assert.equal(r.smart[0], "gemini-3-pro-preview");
  assert.ok(r.smart.indexOf("gemini-2.5-pro") < r.smart.indexOf("gemini-3-flash-preview"));
  assert.equal(r.fast[0], "gemini-2.5-flash-lite");
  for (const id of [...r.smart, ...r.fast]) assert.doesNotMatch(id, /embed|tts|image|live|robotics|computer-use/);
  assert.ok(r.smart.includes("gemma-4-31b-it"));
});

function setup(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; body?: any }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { calls, impl };
}

test("fetches the model list once and uses the best model", async () => {
  const f = setup((url) => (url.includes("/models?") ? Response.json(LIST) : ok("hi")));
  const router = createRouter({ providers: [googleProvider({ apiKey: "k", fetchImpl: f.impl })], fetchImpl: f.impl, hedgeMs: 0 });
  const res = await router.chat({ messages: [{ role: "user", content: "x" }] });
  await router.chat({ messages: [{ role: "user", content: "x" }], tier: "fast" });
  assert.equal(res.provider, "google");
  assert.equal(f.calls.filter((c) => c.url.includes("/models?")).length, 1);
  assert.equal(f.calls.find((c) => c.url.endsWith("/chat/completions"))!.body.model, "gemini-3-pro-preview");
});

test("429 on one model fails over to the next Google model", async () => {
  const f = setup((url, init) => {
    if (url.includes("/models?")) return Response.json(LIST);
    return JSON.parse(String(init.body)).model === "gemini-3-pro-preview" ? new Response("RESOURCE_EXHAUSTED", { status: 429 }) : ok("second");
  });
  const router = createRouter({ providers: [googleProvider({ apiKey: "k", fetchImpl: f.impl })], fetchImpl: f.impl, hedgeMs: 0 });
  const res = await router.chat({ messages: [{ role: "user", content: "x" }] });
  assert.equal(res.text, "second");
  assert.equal(res.provider, "google");
  assert.equal(res.attempts[0]!.status, 429);
});

test("geo-block 400 fails over to the next host and cools Google for an hour", async () => {
  let t = 0;
  const f = setup((url) => {
    if (url.includes("/models?")) return Response.json(LIST);
    if (url.includes("generativelanguage")) return new Response("User location is not supported for the API use.", { status: 400 });
    return ok("fallback");
  });
  const other = { name: "other", baseUrl: "https://o.test/v1", models: { "gpt-oss-120b": "x" } };
  const router = createRouter({ providers: [googleProvider({ apiKey: "k", fetchImpl: f.impl, now: () => t }), other], fetchImpl: f.impl, hedgeMs: 0, now: () => t });
  const res = await router.chat({ messages: [{ role: "user", content: "x" }] });
  assert.equal(res.provider, "other");
  const googleCalls = () => f.calls.filter((c) => c.url.includes("generativelanguage") && c.url.endsWith("/chat/completions")).length;
  assert.equal(googleCalls(), 1);
  t += 30 * 60_000;
  await router.chat({ messages: [{ role: "user", content: "x" }] });
  assert.equal(googleCalls(), 1);
});

test("list failure uses the static fallback; pins win", async () => {
  const f = setup((url) => (url.includes("/models?") ? new Response("no", { status: 500 }) : ok("fine")));
  const router = createRouter({ providers: [googleProvider({ apiKey: "k", fetchImpl: f.impl, smartModel: "gemini-x-pro" })], fetchImpl: f.impl, hedgeMs: 0 });
  await router.chat({ messages: [{ role: "user", content: "x" }] });
  assert.equal(f.calls.find((c) => c.url.endsWith("/chat/completions"))!.body.model, "gemini-x-pro");
  const g = googleProvider({ apiKey: "k", fetchImpl: f.impl });
  await g.prepare!();
  assert.deepEqual(g.dynamicModels!("fast"), ["gemini-flash-latest", "gemini-flash-lite-latest"]);
});

test("env: no key means no google provider; with a key it is first", () => {
  assert.ok(!providersFromEnv({ GROQ_API_KEY: "g" }).some((p) => p.name === "google"));
  assert.equal(providersFromEnv({ GROQ_API_KEY: "g", GEMINI_API_KEY: "k" })[0]!.name, "google");
  assert.equal(providersFromEnv({ GOOGLE_API_KEY: "k" })[0]!.name, "google");
  const order = providersFromEnv({ GROQ_API_KEY: "g", GEMINI_API_KEY: "k", AI_PROVIDER_ORDER: "groq,google" });
  assert.equal(order[0]!.name, "groq");
});
