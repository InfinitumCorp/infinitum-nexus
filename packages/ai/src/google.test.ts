import { test } from "node:test";
import assert from "node:assert/strict";
import { rankModels, googleProvider } from "./google.ts";
import { createRouter } from "./router.ts";
import { providersFromEnv } from "./env.ts";

const LIST = {
  models: [
    "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-pro-preview", "gemini-3-flash-preview",
    "gemini-2.5-flash-preview-tts", "gemini-embedding-001", "gemini-2.5-flash-image", "gemini-live-2.5-flash",
    "gemma-4-31b-it", "gemma-4-26b-a4b-it", "gemma-3-27b-it", "gemini-4-hydrogen", "gemini-flash-latest", "gemini-flash-lite-latest",
    "gemini-3.1-flash-lite-preview", "nano-banana-pro", "lyria-3", "gemini-omni-flash", "gemini-3-flash-transcribe", "gemini-3-pro-customtools",
    "gemini-3-antigravity", "deep-research-pro-preview", "gemini-2.5-flash-native-audio", "gemini-robotics-er-1.5", "gemini-2.5-computer-use-preview",
  ].map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ["generateContent"] })).concat([
    { name: "models/text-embedding", supportedGenerationMethods: ["embedContent"] },
  ]),
};
const ok = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: "stop" }], usage: {} });

test("ranks smart and fast tiers in the live-tested order, dropping non-chat models", () => {
  const r = rankModels(LIST.models.map((m) => m.name.slice(7)));
  assert.equal(r.smart[0], "gemini-4-hydrogen");
  const at = (id: string) => r.smart.indexOf(id);
  assert.ok(at("gemini-flash-latest") < at("gemini-3-pro-preview"));
  assert.ok(at("gemini-3-pro-preview") < at("gemma-4-31b-it"));
  assert.ok(at("gemma-4-31b-it") < at("gemini-flash-lite-latest"));
  assert.ok(at("gemini-flash-lite-latest") < at("gemma-4-26b-a4b-it"));
  assert.equal(r.fast[0], "gemini-flash-lite-latest");
  assert.deepEqual(r.fast.slice(1, 4), ["gemini-2.5-flash-lite", "gemini-3.1-flash-lite-preview", "gemma-4-26b-a4b-it"].slice(0, 3).sort((x, y) => r.fast.indexOf(x) - r.fast.indexOf(y)));
  assert.ok(r.fast.indexOf("gemma-4-26b-a4b-it") < r.fast.indexOf("gemma-4-31b-it"));
  assert.ok(r.fast.indexOf("gemma-4-31b-it") < r.fast.indexOf("gemini-flash-latest"));
  for (const id of [...r.smart, ...r.fast]) assert.doesNotMatch(id, /embed|tts|image|nano-banana|lyria|omni|transcribe|robotics|computer-use|antigravity|deep-research|customtools|live|audio/);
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
  assert.equal(f.calls.find((c) => c.url.endsWith("/chat/completions"))!.body.model, "gemini-4-hydrogen");
});

test("429 on one model fails over to the next Google model", async () => {
  const f = setup((url, init) => {
    if (url.includes("/models?")) return Response.json(LIST);
    return JSON.parse(String(init.body)).model === "gemini-4-hydrogen" ? new Response("RESOURCE_EXHAUSTED", { status: 429 }) : ok("second");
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

const names = (f: ReturnType<typeof setup>) => f.calls.filter((c) => c.url.endsWith("/chat/completions")).map((c) => c.body.model as string);

test("zero-quota 429 cools that model for 24 h; 503 cools for about 60 s", async () => {
  let t = 0;
  const f = setup((url, init) => {
    if (url.includes("/models?")) return Response.json(LIST);
    const m = JSON.parse(String(init.body)).model;
    if (m === "gemini-4-hydrogen") return new Response("The model is overloaded due to high demand", { status: 503 });
    if (m === "gemini-flash-latest") return new Response("You exceeded your current quota, please check your plan and billing details. limit: 0", { status: 429 });
    return ok("fine");
  });
  const router = createRouter({ providers: [googleProvider({ apiKey: "k", fetchImpl: f.impl, now: () => t })], fetchImpl: f.impl, hedgeMs: 0, now: () => t });
  const req = { messages: [{ role: "user" as const, content: "x" }] };
  assert.equal((await router.chat(req)).provider, "google");
  assert.deepEqual(names(f).slice(0, 2), ["gemini-4-hydrogen", "gemini-flash-latest"]);
  const used = () => names(f);
  t += 120_000; // 503 cooled ~60 s, zero quota still cooling
  await router.chat(req);
  assert.equal(used().filter((m) => m === "gemini-4-hydrogen").length, 2);
  assert.equal(used().filter((m) => m === "gemini-flash-latest").length, 1);
  t += 24 * 60 * 60_000;
  await router.chat(req);
  assert.equal(used().filter((m) => m === "gemini-flash-latest").length, 2);
});

test("every Google model failing ends on the next provider", async () => {
  const f = setup((url) => {
    if (url.includes("/models?")) return Response.json(LIST);
    return url.includes("generativelanguage") ? new Response("high demand", { status: 503 }) : ok("backup");
  });
  const other = { name: "other", baseUrl: "https://o.test/v1", models: { "gpt-oss-120b": "x" } };
  const router = createRouter({ providers: [googleProvider({ apiKey: "k", fetchImpl: f.impl }), other], fetchImpl: f.impl, hedgeMs: 0 });
  const res = await router.chat({ messages: [{ role: "user", content: "x" }] });
  assert.equal(res.provider, "other");
  assert.ok(res.attempts.filter((a) => a.provider === "google").every((a) => a.status === 503));
});

test("Gemma <thought> and <think> blocks are stripped from the reply", async () => {
  const f = setup((url) => (url.includes("/models?") ? Response.json(LIST) : ok("<thought>plan the answer</thought>\nHello <think>x</think>there")));
  const router = createRouter({ providers: [googleProvider({ apiKey: "k", fetchImpl: f.impl })], fetchImpl: f.impl, hedgeMs: 0 });
  assert.equal((await router.chat({ messages: [{ role: "user", content: "x" }] })).text, "Hello there");
});
