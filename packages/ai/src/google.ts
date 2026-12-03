/**
 * Google Gemini API free tier (AI Studio key on the theinfinitumcorp@gmail.com
 * project; not Vertex AI, not paid) as the first router host.
 *
 * Nobody picks a model: the model list is fetched on first use (cached about
 * 6 hours) and ranked, "smart" = newest Pro, then Flash, then Gemma;
 * "fast" = newest Flash-Lite, then Flash, then Gemma. A 429 or other failure
 * cools down only that model, so the router moves to the next Google model and
 * then to the product's other hosts. The free quota is per Google project and
 * shared by every product, so failover has to be quick.
 *
 * The Gemini API does not serve Russia. A "User location is not supported"
 * 400 cools the whole Google host for one hour. Nothing proxies around it.
 */
import type { Tier } from "./catalog.ts";
import type { Provider } from "./router.ts";

export const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200";
const TTL_MS = 6 * 60 * 60_000;
const GEO_COOLDOWN_MS = 60 * 60_000;
const STATIC_FALLBACK = ["gemini-flash-latest", "gemini-flash-lite-latest"];
const EXCLUDE = /embed|tts|image|audio|live|robotics|computer-use|aqa|imagen|veo|native-audio|learnlm/i;

export interface GoogleOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  smartModel?: string;
  fastModel?: string;
  /** JSON array of model ids, used only if the list call fails. */
  modelsJson?: string;
}

type Family = "pro" | "flash" | "flash-lite" | "gemma";

/** Parse a Google model id into family, version and stability. Null if not a chat model we rank. */
export function parseModelId(id: string): { family: Family; version: number; stable: boolean; size: number } | null {
  if (EXCLUDE.test(id)) return null;
  const stable = !/preview|exp|-\d{2}-\d{2}$|-\d{3}$/.test(id) || /latest/.test(id);
  const g = /^gemma-?(\d+(?:\.\d+)?)/.exec(id);
  if (g) {
    const size = Number(/(\d+)b/i.exec(id)?.[1] ?? 0);
    return { family: "gemma", version: Number(g[1]), stable, size };
  }
  const m = /^gemini-(\d+(?:\.\d+)?)?-?(pro|flash-lite|flash)/.exec(id) ?? /^gemini-(pro|flash-lite|flash)-latest/.exec(id);
  if (!m) return null;
  const fam = (m[2] ?? m[1]) as Family;
  const version = m[2] ? Number(m[1] ?? 0) : 999; // "-latest" aliases always point at the newest
  return { family: fam, version, stable, size: 0 };
}

function best(ids: string[], family: Family): string[] {
  return ids
    .map((id) => ({ id, p: parseModelId(id) }))
    .filter((x): x is { id: string; p: NonNullable<ReturnType<typeof parseModelId>> } => x.p?.family === family)
    .sort((a, b) => b.p.version - a.p.version || Number(b.p.stable) - Number(a.p.stable) || b.p.size - a.p.size || a.id.localeCompare(b.id))
    .map((x) => x.id);
}

/** Rank model ids into the two tiers. Exported for tests. */
export function rankModels(ids: string[]): Record<Tier, string[]> {
  const smart = [...best(ids, "pro"), ...best(ids, "flash"), ...best(ids, "gemma")];
  const fast = [...best(ids, "flash-lite"), ...best(ids, "flash"), ...best(ids, "gemma")];
  const uniq = (l: string[]) => [...new Set(l)];
  return { smart: uniq(smart), fast: uniq(fast) };
}

/** The Google host. Absent (undefined) when there is no key. */
export function googleProvider(opts: GoogleOptions): Provider {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  let ranked: Record<Tier, string[]> | undefined;
  let fetchedAt = 0;
  let inflight: Promise<void> | undefined;

  const pinned = (tier: Tier) => (tier === "smart" ? opts.smartModel : opts.fastModel);

  function fallbackList(): string[] {
    if (opts.modelsJson) {
      try {
        const arr = JSON.parse(opts.modelsJson);
        if (Array.isArray(arr) && arr.every((x) => typeof x === "string") && arr.length) return arr;
      } catch { /* fall through to the static list */ }
    }
    return STATIC_FALLBACK;
  }

  async function refresh() {
    try {
      const res = await fetchImpl(MODELS_URL, { headers: { "x-goog-api-key": opts.apiKey }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { models?: { name?: string; supportedGenerationMethods?: string[] }[] };
      const ids = (body.models ?? [])
        .filter((m) => m.name && m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name!.replace(/^models\//, ""));
      const r = rankModels(ids);
      if (!r.smart.length && !r.fast.length) throw new Error("no usable models");
      ranked = r;
    } catch {
      // Keep a stale list if we have one; otherwise the override list or static fallback.
      ranked ??= { smart: fallbackList(), fast: fallbackList() };
    }
    fetchedAt = now();
  }

  const stale = () => !ranked || now() - fetchedAt > TTL_MS;

  return {
    name: "google",
    baseUrl: GOOGLE_BASE_URL,
    apiKey: opts.apiKey,
    models: {},
    async prepare() {
      if (!stale()) return;
      inflight ??= refresh().finally(() => { inflight = undefined; });
      await inflight;
    },
    dynamicModels(tier) {
      const pin = pinned(tier);
      const list = ranked?.[tier] ?? fallbackList();
      return pin ? [pin, ...list.filter((m) => m !== pin)] : list;
    },
    classify(status, detail) {
      if (status === 400 && /location is not supported/i.test(detail)) return { scope: "provider", cooldownMs: GEO_COOLDOWN_MS };
      // Free-tier quota, access and availability are per model; move to the next Google model.
      if (status === 429 || status === 403 || status === 404 || status >= 500) return { scope: "candidate" };
      return undefined;
    },
  };
}

/** Provider from env, or undefined without a key. GEMINI_API_KEY, else GOOGLE_API_KEY. */
export function googleFromEnv(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): Provider | undefined {
  const apiKey = env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
  if (!apiKey) return undefined;
  return googleProvider({ apiKey, fetchImpl, smartModel: env.GEMINI_SMART_MODEL, fastModel: env.GEMINI_FAST_MODEL, modelsJson: env.GEMINI_MODELS_JSON });
}
