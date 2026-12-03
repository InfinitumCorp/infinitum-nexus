/**
 * Build the router from environment variables, so every app is configured
 * the same way and no app hard-codes a model.
 *
 * Hosts (any subset; tried in this order unless AI_PROVIDER_ORDER is set):
 *   GEMINI_API_KEY (or GOOGLE_API_KEY)     Google Gemini API free tier, tried first; auto/best model discovery
 *                                            (GEMINI_SMART_MODEL, GEMINI_FAST_MODEL, GEMINI_MODELS_JSON override)
 *   AI_BASE_URL (+ AI_API_KEY, AI_MODELS)   self-hosted OpenAI-compatible server (vLLM, SGLang, llama.cpp)
 *   OMNIROUTE_BASE_URL and/or OMNIROUTE_API_KEY (+ OMNIROUTE_SMART_MODEL, OMNIROUTE_FAST_MODEL)
 *                                            a local gateway needs no key; either variable enables it
 *                                            OmniRoute gateway, default http://localhost:20128/v1,
 *                                            model "auto" (OmniRoute picks) unless a combo is named
 *   GROQ_API_KEY, CEREBRAS_API_KEY, TOGETHER_API_KEY, FIREWORKS_API_KEY,
 *   DEEPINFRA_API_KEY, OPENROUTER_API_KEY, AI21_API_KEY,
 *   DEEPSEEK_API_KEY, SILICONFLOW_API_KEY
 *   DeepSeek's own API is https://api.deepseek.com (deepseek-v4-pro, deepseek-flash).
 *   SiliconFlow is https://api.siliconflow.cn/v1.
 *   AI21 serves chat/completions at https://api.ai21.com/studio/v1.
 *   Its Jamba models are not OSI, so map a catalog id with AI_MODEL_MAP.
 *   CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_TOKEN   Workers AI
 *   OLLAMA_BASE_URL                         local Ollama, e.g. http://localhost:11434/v1
 *
 *   AI_PROVIDERS_JSON / AI_PROVIDERS_FILE   add any LLM by config (see registry.ts and the README)
 *
 * Tuning:
 *   AI_MODEL_MAP     JSON {"host": {"canonical-id": "host model name"}} to add or override names
 *   AI_MODELS        "canonical=host-name,..." for AI_BASE_URL (default maps everything to AI_MODEL)
 *   AI_TIMEOUT_MS, AI_HEDGE_MS, AI_COOLDOWN_MS
 */
import { MODELS, PRESETS } from "./catalog.ts";
import { googleFromEnv } from "./google.ts";
import { customProvidersFromEnv } from "./registry.ts";
import { createRouter, type AiRouter, type Provider, type RouterOptions } from "./router.ts";

type Env = Record<string, string | undefined>;

function parsePairs(s: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (s ?? "").split(",")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function providersFromEnv(env: Env = process.env, fetchImpl?: typeof fetch): Provider[] {
  let overrides: Record<string, Record<string, string>> = {};
  if (env.AI_MODEL_MAP) {
    try {
      overrides = JSON.parse(env.AI_MODEL_MAP);
    } catch {
      throw new Error("AI_MODEL_MAP must be JSON like {\"groq\": {\"gpt-oss-120b\": \"openai/gpt-oss-120b\"}}");
    }
  }
  const list: Provider[] = [];

  // Gemini free tier (AI Studio key on theinfinitumcorp@gmail.com) goes first; AI_PROVIDER_ORDER can still move it.
  const google = googleFromEnv(env, fetchImpl);
  if (google) list.push(google);

  if (env.AI_BASE_URL) {
    const models = parsePairs(env.AI_MODELS);
    if (Object.keys(models).length === 0 && env.AI_MODEL) models["self-hosted"] = env.AI_MODEL;
    list.push({ name: "self-hosted", baseUrl: env.AI_BASE_URL, apiKey: env.AI_API_KEY, models });
  }

  if (env.OMNIROUTE_API_KEY || env.OMNIROUTE_BASE_URL) {
    list.push({
      name: "omniroute",
      baseUrl: env.OMNIROUTE_BASE_URL ?? "http://localhost:20128/v1",
      apiKey: env.OMNIROUTE_API_KEY,
      models: {},
      tierModels: { smart: env.OMNIROUTE_SMART_MODEL ?? "auto", fast: env.OMNIROUTE_FAST_MODEL ?? env.OMNIROUTE_SMART_MODEL ?? "auto" },
    });
  }

  for (const preset of PRESETS) {
    if (preset.name === "ollama") {
      if (env.OLLAMA_BASE_URL) list.push({ name: "ollama", baseUrl: env.OLLAMA_BASE_URL, models: { ...preset.models } });
      continue;
    }
    const apiKey = preset.keyEnv ? env[preset.keyEnv] : undefined;
    if (apiKey) list.push({ name: preset.name, baseUrl: preset.baseUrl, apiKey, models: { ...preset.models } });
  }

  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_TOKEN) {
    list.push({
      name: "cloudflare",
      baseUrl: `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`,
      apiKey: env.CLOUDFLARE_AI_TOKEN,
      models: {
        "gpt-oss-120b": "@cf/openai/gpt-oss-120b",
        "gpt-oss-20b": "@cf/openai/gpt-oss-20b",
        "qwen3-32b": "@cf/qwen/qwen3-30b-a3b-fp8",
        "gemma-4-26b-a4b": "@cf/google/gemma-4-26b-a4b-it",
      },
    });
  }

  for (const p of list) Object.assign(p.models, overrides[p.name] ?? {});

  // Config-added providers (AI_PROVIDERS_JSON / AI_PROVIDERS_FILE) slot in by priority: Google is 10, the other
  // built-ins keep their relative order from 100 up, custom entries default to 500.
  const custom = customProvidersFromEnv(env, { fetchImpl, taken: list.map((p) => p.name) });
  if (custom.length) {
    const ranked = [...list.map((p, i) => ({ p, priority: p.name === "google" ? 10 : 100 + i })), ...custom.map((c) => ({ p: c.provider, priority: c.priority }))];
    list.splice(0, list.length, ...ranked.sort((a, b) => a.priority - b.priority).map((x) => x.p));
  }

  const order = (env.AI_PROVIDER_ORDER ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (order.length) list.sort((a, b) => rank(order, a.name) - rank(order, b.name));
  // A gateway with no tier model and no per-model names can't serve anything.
  return list.filter((p) => Object.keys(p.models).length > 0 || p.tierModels?.smart || p.tierModels?.fast || p.dynamicModels);
}

function rank(order: string[], name: string) {
  const i = order.indexOf(name);
  return i < 0 ? order.length : i;
}

const num = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);

export function routerFromEnv(env: Env = process.env, extra: Partial<RouterOptions> = {}): AiRouter {
  return createRouter({
    providers: providersFromEnv(env, extra.fetchImpl),
    timeoutMs: num(env.AI_TIMEOUT_MS),
    hedgeMs: num(env.AI_HEDGE_MS),
    cooldownMs: num(env.AI_COOLDOWN_MS),
    ...extra,
  });
}

/** Shared process-wide router, so health and cool-downs are shared by every caller. */
let shared: AiRouter | undefined;
export function sharedRouter(): AiRouter {
  return (shared ??= routerFromEnv());
}

export { MODELS };
