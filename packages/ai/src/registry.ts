/**
 * Pluggable provider registry: add ANY LLM by configuration, no code change.
 *
 * AI_PROVIDERS_JSON (a JSON array) and/or AI_PROVIDERS_FILE (path to one) hold entries like
 *   {"name":"mistral","kind":"openai","baseUrl":"https://api.mistral.ai/v1","apiKeyEnv":"MISTRAL_API_KEY",
 *    "smart":["mistral-large-latest"],"fast":["mistral-small-latest"],"priority":20,"headers":{},"enabled":true}
 *
 * kind "openai"    any OpenAI-compatible server (OpenRouter, Groq, Together, DeepSeek, Mistral, xAI, vLLM, Ollama,
 *                  LM Studio, OmniRoute, Azure-style base URLs)
 * kind "anthropic" the Messages API (x-api-key + anthropic-version), mapped to and from the router's neutral format
 * kind "gemini"    the Google provider (auto/best discovery)
 * smart / fast     a list (tried in order) or "auto" (discovered from GET {baseUrl}/models)
 *
 * The key is read from the env var named by apiKeyEnv. Entries that embed a literal key are rejected, and keys are
 * never logged. A bad entry is skipped with one warning, never a crash.
 */
import { googleProvider } from "./google.ts";
import { anthropicFetch, ANTHROPIC_BASE_URL } from "./anthropic.ts";
import type { Tier } from "./catalog.ts";
import type { Provider } from "./router.ts";

type Env = Record<string, string | undefined>;
export type Warn = (message: string) => void;
export interface CustomProvider { provider: Provider; priority: number }

export const DEFAULT_CUSTOM_PRIORITY = 500;
const KINDS = ["openai", "anthropic", "gemini"] as const;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SECRET_FIELDS = /^(api[-_]?key|key|token|secret|password|authorization|bearer)$/i;
const SECRET_HEADERS = /^(authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key|ocp-apim-subscription-key)$/i;
const SKIP_MODELS = /embed|tts|image|whisper|transcri|moderation|rerank|dall-e|audio|realtime|speech|vision-only|guard/i;
const FAST_MODELS = /mini|small|flash|lite|haiku|instant|nano|tiny|8b|7b/i;
const TTL_MS = 6 * 60 * 60_000;

const warned = new Set<string>();
export const defaultWarn: Warn = (m) => {
  if (warned.has(m)) return;
  warned.add(m);
  console.warn(`[ai] ${m}`);
};

/** Read the JSON array(s) from AI_PROVIDERS_JSON and AI_PROVIDERS_FILE. */
export function loadEntries(env: Env, warn: Warn = defaultWarn): unknown[] {
  const out: unknown[] = [];
  const add = (text: string, source: string) => {
    try {
      const v = JSON.parse(text);
      if (Array.isArray(v)) out.push(...v);
      else warn(`${source} must be a JSON array of providers; ignored.`);
    } catch {
      warn(`${source} is not valid JSON; ignored.`);
    }
  };
  if (env.AI_PROVIDERS_FILE) {
    try {
      const fs = (process as { getBuiltinModule?: (m: string) => { readFileSync(p: string, e: string): string } }).getBuiltinModule?.("node:fs");
      if (!fs) throw new Error("no file access");
      add(fs.readFileSync(env.AI_PROVIDERS_FILE, "utf8"), "AI_PROVIDERS_FILE");
    } catch {
      warn("AI_PROVIDERS_FILE could not be read; ignored.");
    }
  }
  if (env.AI_PROVIDERS_JSON?.trim()) add(env.AI_PROVIDERS_JSON, "AI_PROVIDERS_JSON");
  return out;
}

type Spec = "auto" | string[];
interface Entry {
  name: string; kind: (typeof KINDS)[number]; baseUrl: string; apiKeyEnv?: string;
  smart: Spec; fast: Spec; priority: number; headers: Record<string, string>;
}

function spec(v: unknown): Spec | undefined {
  if (v === undefined) return "auto";
  if (v === "auto") return "auto";
  if (typeof v === "string" && v.trim()) return [v.trim()];
  if (Array.isArray(v) && v.length && v.every((x) => typeof x === "string" && x.trim())) return v.map((x: string) => x.trim());
  return undefined;
}

/** Validate one raw entry. Returns the entry, or a reason string (never containing a key). */
export function validateEntry(raw: unknown): Entry | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "entry is not an object";
  const e = raw as Record<string, unknown>;
  const name = typeof e.name === "string" ? e.name.trim() : "";
  if (!/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(name)) return "name is missing or invalid";
  const bad = Object.keys(e).find((k) => SECRET_FIELDS.test(k));
  if (bad) return `"${name}": field "${bad}" would embed a key; use apiKeyEnv with an environment variable name`;
  if (!KINDS.includes(e.kind as never)) return `"${name}": kind must be one of ${KINDS.join(", ")}`;
  if (e.apiKeyEnv !== undefined && (typeof e.apiKeyEnv !== "string" || !ENV_NAME.test(e.apiKeyEnv))) {
    return `"${name}": apiKeyEnv must be an environment variable name, not a key`;
  }
  const headers: Record<string, string> = {};
  if (e.headers !== undefined) {
    if (!e.headers || typeof e.headers !== "object" || Array.isArray(e.headers)) return `"${name}": headers must be an object`;
    for (const [k, v] of Object.entries(e.headers)) {
      if (typeof v !== "string") return `"${name}": header "${k}" must be a string`;
      if (SECRET_HEADERS.test(k)) return `"${name}": header "${k}" would embed a key; use apiKeyEnv`;
      headers[k] = v;
    }
  }
  const kind = e.kind as Entry["kind"];
  const baseUrl = typeof e.baseUrl === "string" && e.baseUrl.trim() ? e.baseUrl.trim() : kind === "anthropic" ? ANTHROPIC_BASE_URL : "";
  if (kind !== "gemini" && !/^https?:\/\/[^\s/]+/i.test(baseUrl)) return `"${name}": baseUrl must be an http(s) URL`;
  if (/^https?:\/\/[^/]*@/i.test(baseUrl)) return `"${name}": baseUrl must not embed credentials`;
  const smart = spec(e.smart), fast = spec(e.fast);
  if (!smart || !fast) return `"${name}": smart and fast must be "auto" or a non-empty list of model names`;
  const priority = e.priority === undefined ? DEFAULT_CUSTOM_PRIORITY : Number(e.priority);
  if (!Number.isFinite(priority)) return `"${name}": priority must be a number`;
  if (kind === "gemini" && !e.apiKeyEnv) return `"${name}": kind gemini needs apiKeyEnv`;
  return { name, kind, baseUrl, apiKeyEnv: e.apiKeyEnv as string | undefined, smart, fast, priority, headers };
}

/** Rank a discovered model-id list into tiers (cheap/small names first for fast, the rest first for smart). */
export function rankDiscovered(ids: string[]): Record<Tier, string[]> {
  const usable = [...new Set(ids)].filter((id) => !SKIP_MODELS.test(id));
  const small = usable.filter((id) => FAST_MODELS.test(id));
  const big = usable.filter((id) => !FAST_MODELS.test(id));
  return { smart: [...big, ...small].slice(0, 8), fast: [...small, ...big].slice(0, 8) };
}

/** A provider whose smart/fast lists are fixed, or discovered from GET {baseUrl}/models for "auto". */
function listProvider(e: Entry, base: Pick<Provider, "baseUrl" | "apiKey" | "headers" | "fetch">, fetchImpl: typeof fetch, now: () => number): Provider {
  let found: Record<Tier, string[]> | undefined;
  let at = 0;
  let inflight: Promise<void> | undefined;
  const auto = e.smart === "auto" || e.fast === "auto";
  const authHeaders: Record<string, string> = e.kind === "anthropic"
    ? { "x-api-key": base.apiKey ?? "", "anthropic-version": "2023-06-01" }
    : base.apiKey ? { authorization: `Bearer ${base.apiKey}` } : {};
  async function refresh() {
    try {
      const res = await fetchImpl(`${e.baseUrl.replace(/\/+$/, "")}/models`, { headers: { ...authHeaders, ...e.headers }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { data?: { id?: string }[]; models?: { id?: string; name?: string }[] };
      const ids = (body.data ?? body.models ?? []).map((m) => (m as { id?: string }).id ?? (m as { name?: string }).name).filter((x): x is string => typeof x === "string");
      found = rankDiscovered(ids);
    } catch {
      found ??= { smart: [], fast: [] }; // nothing discovered: this host contributes no candidates until the next refresh
    }
    at = now();
  }
  return {
    name: e.name,
    ...base,
    models: {},
    prepare: auto ? async () => {
      if (found && now() - at < TTL_MS) return;
      inflight ??= refresh().finally(() => { inflight = undefined; });
      await inflight;
    } : undefined,
    dynamicModels: (tier) => {
      const s = tier === "smart" ? e.smart : e.fast;
      return s === "auto" ? found?.[tier] ?? [] : s;
    },
  };
}

/** Build the custom providers named in the env. Bad or unusable entries are skipped with one warning each. */
export function customProvidersFromEnv(env: Env, opts: { fetchImpl?: typeof fetch; warn?: Warn; now?: () => number; taken?: string[] } = {}): CustomProvider[] {
  const warn = opts.warn ?? defaultWarn;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const seen = new Set(opts.taken ?? []);
  const out: CustomProvider[] = [];
  for (const raw of loadEntries(env, warn)) {
    if (raw && typeof raw === "object" && (raw as { enabled?: unknown }).enabled === false) continue;
    const e = validateEntry(raw);
    if (typeof e === "string") { warn(`AI_PROVIDERS entry skipped: ${e}`); continue; }
    if (seen.has(e.name)) { warn(`AI_PROVIDERS entry skipped: "${e.name}" duplicates another provider name`); continue; }
    const apiKey = e.apiKeyEnv ? env[e.apiKeyEnv] : undefined;
    if (e.apiKeyEnv && !apiKey) { warn(`AI_PROVIDERS entry skipped: "${e.name}" needs ${e.apiKeyEnv}, which is not set`); continue; }
    seen.add(e.name);
    const headers = Object.keys(e.headers).length ? e.headers : undefined;
    let provider: Provider;
    if (e.kind === "gemini") {
      const g = googleProvider({ apiKey: apiKey!, fetchImpl, now, smartModel: Array.isArray(e.smart) ? e.smart[0] : undefined, fastModel: Array.isArray(e.fast) ? e.fast[0] : undefined });
      provider = { ...g, name: e.name };
    } else if (e.kind === "anthropic") {
      const fetchA = anthropicFetch({ baseUrl: e.baseUrl, apiKey: apiKey ?? "", headers, fetchImpl });
      provider = listProvider(e, { baseUrl: e.baseUrl, apiKey, headers, fetch: fetchA }, fetchImpl, now);
      delete provider.apiKey; // the adapter sends x-api-key; the router must not add a Bearer header
    } else provider = listProvider(e, { baseUrl: e.baseUrl, apiKey, headers }, fetchImpl, now);
    out.push({ provider, priority: e.priority });
  }
  return out;
}
