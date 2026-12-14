import { afterEach, describe, expect, it } from "vitest";
import { handleApi } from "../worker/api.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Records upstream calls; answers each with `reply`. */
function upstream(reply: () => Promise<Response> = async () => new Response('{"id":"p1"}', { status: 202 })) {
  const seen: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => { seen.push({ url, init }); return reply(); }) as typeof fetch;
  return seen;
}

const env = { CONJURE_URL: "https://conjure.test", CONJURE_KEY: "k" };
const ask = (body: string, type = "application/json") =>
  handleApi(new Request("https://w.test/api/conjure", { method: "POST", headers: { "content-type": type }, body }), env);

/** A chunked body with no declared length, which counts how much of it was pulled. */
function endless(path: string) {
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (state.pulled >= 4_000_000) return c.close();
      state.pulled += 1000;
      c.enqueue(new Uint8Array(1000).fill(32));
    },
  });
  const request = new Request(`https://w.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" } as RequestInit);
  return { state, request };
}

describe("wallet API limits", () => {
  it("forwards a well-formed swarm question", async () => {
    const seen = upstream();
    expect((await ask(JSON.stringify({ question: "Will ETH rise?", context: "c".repeat(3000) })))!.status).toBe(202);
    const sent = JSON.parse(String(seen[0]!.init!.body)) as { question: string; context: string };
    expect(sent.question).toBe("Will ETH rise?");
    expect(sent.context).toHaveLength(2000);
  });

  it("refuses a question or context that is not text", async () => {
    const seen = upstream();
    for (const body of [{ question: 5 }, { question: { a: 1 } }, { question: ["x"] }, { question: "   " }, { question: "q", context: { a: 1 } }]) {
      expect((await ask(JSON.stringify(body)))!.status).toBe(400);
    }
    expect((await ask("null"))!.status).toBe(400);
    expect((await ask("{"))!.status).toBe(400);
    expect(seen).toEqual([]);
  });

  it("only takes swarm questions sent as JSON, so another site's form cannot spend the key", async () => {
    const seen = upstream();
    expect((await ask('{"question":"q"}', "text/plain"))!.status).toBe(415);
    expect(seen).toEqual([]);
  });

  it("stops reading an oversized body early", async () => {
    const seen = upstream();
    for (const path of ["/api/conjure", "/api/derive/mainnet/get_ticker"]) {
      const { state, request } = endless(path);
      expect((await handleApi(request, env))!.status).toBe(413);
      expect(state.pulled).toBeLessThan(100_000);
    }
    expect(seen).toEqual([]);
  });

  it("answers 502 without details when an upstream cannot be reached", async () => {
    const seen = upstream(async () => { throw new TypeError("connect ECONNREFUSED 10.0.0.1"); });
    const responses = [
      await ask('{"question":"q"}'),
      await handleApi(new Request("https://w.test/api/conjure/p1"), env),
      await handleApi(new Request("https://w.test/api/kalshi/events"), env),
      await handleApi(new Request("https://w.test/api/derive/mainnet/get_ticker", { method: "POST", body: "{}" }), env),
    ];
    for (const res of responses) {
      expect(res!.status).toBe(502);
      expect(await res!.text()).not.toContain("ECONNREFUSED");
    }
    for (const call of seen) expect(call.init?.signal).toBeInstanceOf(AbortSignal);
  });
});
