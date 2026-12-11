/**
 * Google Gemini API free tier for VEIL Answers, tried before Workers AI.
 * The key (GEMINI_API_KEY or GOOGLE_API_KEY, an AI Studio key on the theinfinitumcorp@gmail.com
 * project) lives only in the Worker's secrets. The browser never sees it.
 * The "-latest" aliases always point at Google's newest Flash / Flash-Lite, so no model is hard-coded.
 * Any failure (quota 429, geo-block 400, 5xx, timeout) returns null and the caller falls back to Workers AI.
 * Google is parked for an hour after a geo-block; the Gemini API does not serve Russia and nothing proxies around that.
 */
const BASE = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const AUTO = ["gemini-flash-latest", "gemini-flash-lite-latest"];
let parkedUntil = 0;
const cool = new Map();

export const googleKey = (env) => env?.GEMINI_API_KEY || env?.GOOGLE_API_KEY || "";

/** Run one chat on Google. Returns the OpenAI-style reply, an SSE stream when `stream`, or null to fall back. */
export async function googleRun(env, input, { fetchImpl = fetch, now = Date.now, fast = false } = {}) {
  const key = googleKey(env);
  if (!key || now() < parkedUntil) return null;
  const pin = fast ? env.GEMINI_FAST_MODEL : env.GEMINI_SMART_MODEL;
  const models = [...(pin ? [pin] : []), ...(fast ? [...AUTO].reverse() : AUTO)].filter((m, i, a) => a.indexOf(m) === i);
  for (const model of models) {
    if ((cool.get(model) || 0) > now()) continue;
    try {
      const res = await fetchImpl(BASE, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, ...input }),
        signal: AbortSignal.timeout(input.stream ? 20000 : 30000),
      });
      if (res.ok) return input.stream ? res.body : await res.json();
      const detail = (await res.text().catch(() => "")).slice(0, 200);
      if (res.status === 400 && /location is not supported/i.test(detail)) { parkedUntil = now() + 3600_000; return null; }
      const retry = Number(res.headers.get("retry-after"));
      cool.set(model, now() + (retry > 0 ? Math.min(retry, 600) * 1000 : 30_000));
    } catch {
      cool.set(model, now() + 30_000);
    }
  }
  return null;
}
