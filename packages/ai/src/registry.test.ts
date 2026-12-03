import { test } from "node:test";
import assert from "node:assert/strict";
import { customProvidersFromEnv, validateEntry, rankDiscovered } from "./registry.ts";
import { toAnthropicMessages } from "./anthropic.ts";
import { providersFromEnv } from "./env.ts";
import { createRouter } from "./router.ts";

const mistral = { name: "mistral", kind: "openai", baseUrl: "https://api.mistral.ai/v1", apiKeyEnv: "MISTRAL_API_KEY", smart: ["mistral-large-latest"], fast: ["mistral-small-latest"], priority: 20 };
const claude = { name: "claude", kind: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY", smart: ["claude-x"], fast: ["claude-y"], priority: 30 };
const env = (entries: unknown[], extra: Record<string, string> = {}) => ({ AI_PROVIDERS_JSON: JSON.stringify(entries), MISTRAL_API_KEY: "m-secret-1", ANTHROPIC_API_KEY: "a-secret-2", ...extra });
const messages: string[] = [];
const warn = (m: string) => { messages.push(m); };

test("parses and validates entries; bad entries warn once and are skipped", () => {
  messages.length = 0;
  const out = customProvidersFromEnv(env([mistral, { name: "x", kind: "nope" }, "junk", { ...claude, enabled: false }, { ...mistral, name: "nokey", apiKeyEnv: "UNSET_KEY" }]), { warn });
  assert.deepEqual(out.map((c) => c.provider.name), ["mistral"]);
  assert.equal(out[0]!.priority, 20);
  assert.equal(messages.length, 3);
  assert.deepEqual(out[0]!.provider.dynamicModels!("smart"), ["mistral-large-latest"]);
  customProvidersFromEnv({ AI_PROVIDERS_JSON: "{not json" }, { warn });
  assert.match(messages.at(-1)!, /not valid JSON/);
});

test("literal keys are rejected and never logged", () => {
  messages.length = 0;
  const literal = "sk-live-0123456789abcdefSECRET";
  for (const bad of [
    { ...mistral, apiKey: literal },
    { ...mistral, apiKeyEnv: literal },
    { ...mistral, headers: { Authorization: `Bearer ${literal}` } },
    { ...mistral, headers: { "x-api-key": literal } },
    { ...mistral, baseUrl: `https://user:${literal}@api.mistral.ai/v1` },
  ]) assert.equal(typeof validateEntry(bad), "string");
  const out = customProvidersFromEnv({ AI_PROVIDERS_JSON: JSON.stringify([{ ...mistral, apiKey: literal }]), MISTRAL_API_KEY: "m-secret-1" }, { warn });
  assert.equal(out.length, 0);
  assert.ok(!messages.join("\n").includes(literal) && !messages.join("\n").includes("m-secret-1"));
});

test("priority orders custom providers next to the built-ins; Google stays first", () => {
  const e = { ...env([{ ...mistral, priority: 5 }, { ...claude, priority: 150 }, { ...mistral, name: "late", priority: 700 }]), GEMINI_API_KEY: "g", GROQ_API_KEY: "q", CEREBRAS_API_KEY: "c" };
  const names = providersFromEnv(e).map((p) => p.name);
  assert.equal(names[0], "mistral"); // priority 5 beats Google's 10 only when asked for
  assert.deepEqual(names.slice(1, 3), ["google", "groq"]);
  assert.ok(names.indexOf("cerebras") < names.indexOf("claude") && names.indexOf("claude") < names.indexOf("late"));
  const dflt = providersFromEnv({ ...e, AI_PROVIDERS_JSON: JSON.stringify([{ ...mistral, priority: 20 }]) }).map((p) => p.name);
  assert.deepEqual(dflt.slice(0, 2), ["google", "mistral"]);
  assert.equal(providersFromEnv({ ...e, AI_PROVIDER_ORDER: "groq" })[0]!.name, "groq");
});

function setup(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; headers: Record<string, string>; body?: any }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { calls, impl };
}
const req = { messages: [{ role: "user" as const, content: "hi" }] };

test("openai adapter: bearer key, custom headers, listed model, auto discovery", async () => {
  const f = setup((url) => (url.endsWith("/models")
    ? Response.json({ data: [{ id: "big-1" }, { id: "text-embedding-3" }, { id: "tiny-mini" }] })
    : Response.json({ choices: [{ message: { content: "yo" }, finish_reason: "stop" }], usage: {} })));
  const [c] = customProvidersFromEnv(env([{ ...mistral, smart: "auto", fast: "auto", headers: { "x-team": "t" } }]), { fetchImpl: f.impl, warn });
  const router = createRouter({ providers: [c!.provider], fetchImpl: f.impl, hedgeMs: 0 });
  assert.equal((await router.chat(req)).text, "yo");
  assert.equal((await router.chat({ ...req, tier: "fast" })).model, "mistral:tiny-mini");
  const chat = f.calls.filter((x) => x.url.endsWith("/chat/completions"));
  assert.equal(chat[0]!.body.model, "big-1");
  assert.equal(chat[0]!.headers.authorization, "Bearer m-secret-1");
  assert.equal(chat[0]!.headers["x-team"], "t");
  assert.deepEqual(rankDiscovered(["a-embed", "z-flash"]), { smart: ["z-flash"], fast: ["z-flash"] });
});

test("anthropic adapter: Messages request, x-api-key, tool calls both ways", async () => {
  const f = setup(() => Response.json({
    content: [{ type: "text", text: "calling" }, { type: "tool_use", id: "tu_1", name: "lookup", input: { q: "x" } }],
    stop_reason: "tool_use", usage: { input_tokens: 7, output_tokens: 3 },
  }));
  const [c] = customProvidersFromEnv(env([claude]), { fetchImpl: f.impl, warn });
  assert.equal(c!.provider.apiKey, undefined);
  const router = createRouter({ providers: [c!.provider], fetchImpl: f.impl, hedgeMs: 0 });
  const r = await router.chat({
    system: "be brief", tools: [{ name: "lookup", description: "d", parameters: { type: "object" } }],
    messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "", toolCalls: [{ id: "tu_0", name: "lookup", arguments: { q: "a" } }] }, { role: "tool", toolCallId: "tu_0", content: "found" }],
  });
  assert.deepEqual(r.toolCalls, [{ id: "tu_1", name: "lookup", arguments: { q: "x" } }]);
  assert.equal(r.finishReason, "tool_calls");
  assert.deepEqual(r.usage, { inputTokens: 7, outputTokens: 3 });
  const call = f.calls[0]!;
  assert.equal(call.url, "https://api.anthropic.com/v1/messages");
  assert.equal(call.headers["x-api-key"], "a-secret-2");
  assert.equal(call.headers["anthropic-version"], "2023-06-01");
  assert.equal(call.headers.authorization, undefined);
  assert.equal(call.body.system, "be brief");
  assert.deepEqual(call.body.tools[0], { name: "lookup", description: "d", input_schema: { type: "object" } });
  assert.deepEqual(call.body.messages.at(-1), { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_0", content: "found" }] });
  assert.equal(toAnthropicMessages([{ role: "system", content: "s" }]).messages.length, 0);
});

test("a failing custom provider fails over to the next one", async () => {
  const f = setup((url) => (url.includes("mistral") ? new Response("boom", { status: 500 }) : Response.json({ choices: [{ message: { content: "from claude" }, finish_reason: "stop" }], usage: {} })));
  const g = setup(() => Response.json({ content: [{ type: "text", text: "from claude" }], stop_reason: "end_turn", usage: {} }));
  const [m] = customProvidersFromEnv(env([mistral]), { fetchImpl: f.impl, warn });
  const [a] = customProvidersFromEnv(env([claude]), { fetchImpl: g.impl, warn });
  const router = createRouter({ providers: [m!.provider, a!.provider], fetchImpl: f.impl, hedgeMs: 0 });
  const r = await router.chat(req);
  assert.equal(r.provider, "claude");
  assert.equal(r.attempts[0]!.provider, "mistral");
  assert.equal(r.attempts[0]!.ok, false);
});
