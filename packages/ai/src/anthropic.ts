/**
 * Anthropic Messages API as a router host. The router speaks OpenAI chat/completions; this fetch wrapper maps that
 * request to POST {baseUrl}/messages (x-api-key + anthropic-version) and the reply back, tool calls included.
 * The key lives only in this closure and is never logged.
 */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
const VERSION = "2023-06-01";

type Json = Record<string, any>;

/** OpenAI-format chat messages -> Anthropic system + messages. Consecutive tool results share one user turn. */
export function toAnthropicMessages(messages: Json[]): { system?: string; messages: Json[] } {
  const system = messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n\n");
  const out: Json[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool") {
      const block = { type: "tool_result", tool_use_id: m.tool_call_id, content: String(m.content ?? "") };
      const last = out.at(-1);
      if (last?.role === "user" && Array.isArray(last.content) && last.content.every((b: Json) => b.type === "tool_result")) last.content.push(block);
      else out.push({ role: "user", content: [block] });
    } else if (m.role === "assistant") {
      const blocks: Json[] = [];
      if (m.content) blocks.push({ type: "text", text: String(m.content) });
      for (const t of m.tool_calls ?? []) {
        let input: unknown = {};
        try { input = JSON.parse(t.function?.arguments || "{}"); } catch { /* keep {} */ }
        blocks.push({ type: "tool_use", id: t.id, name: t.function?.name, input });
      }
      out.push({ role: "assistant", content: blocks.length ? blocks : [{ type: "text", text: "(no text)" }] });
    } else out.push({ role: "user", content: String(m.content ?? "") });
  }
  return { system: system || undefined, messages: out };
}

/** Anthropic reply -> OpenAI chat.completion shape. */
export function fromAnthropicReply(r: Json): Json {
  const blocks: Json[] = Array.isArray(r.content) ? r.content : [];
  const content = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
  const tool_calls = blocks
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
  const finish_reason = r.stop_reason === "max_tokens" ? "length" : tool_calls.length ? "tool_calls" : "stop";
  return {
    choices: [{ message: { content: content || null, ...(tool_calls.length ? { tool_calls } : {}) }, finish_reason }],
    usage: { prompt_tokens: r.usage?.input_tokens ?? 0, completion_tokens: r.usage?.output_tokens ?? 0 },
  };
}

/** A fetch that serves chat/completions from the Messages API; other URLs pass through. */
export function anthropicFetch(opts: { baseUrl: string; apiKey: string; headers?: Record<string, string>; fetchImpl?: typeof fetch }): typeof fetch {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const real = opts.fetchImpl ?? fetch;
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = { "content-type": "application/json", "x-api-key": opts.apiKey, "anthropic-version": VERSION, ...opts.headers };
    if (!String(url).endsWith("/chat/completions")) return real(url, { ...init, headers: { ...init?.headers as Record<string, string>, ...headers } });
    const req = JSON.parse(String(init?.body ?? "{}")) as Json;
    const { system, messages } = toAnthropicMessages(req.messages ?? []);
    const body: Json = { model: req.model, max_tokens: req.max_tokens ?? 2000, messages };
    if (system) body.system = system;
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.tools?.length) body.tools = req.tools.map((t: Json) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
    const res = await real(`${base}/messages`, { method: "POST", headers, body: JSON.stringify(body), signal: init?.signal });
    if (!res.ok) return res;
    return Response.json(fromAnthropicReply((await res.json().catch(() => ({}))) as Json));
  }) as typeof fetch;
}
