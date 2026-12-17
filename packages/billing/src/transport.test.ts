import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { RevenueClient, RevenueError } from "./index.ts";

async function serve(handler: RequestListener): Promise<{ url: string; server: Server }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const stop = (s: Server) => { s.closeAllConnections(); s.close(); };

test("never follows a redirect, so the partner key stays with the revenue API", async () => {
  const leaked: unknown[] = [];
  const other = await serve((req, res) => { leaked.push(req.headers["x-cid-partner-key"]); res.end("{}"); });
  const api = await serve((_req, res) => { res.writeHead(307, { location: `${other.url}/steal` }); res.end(); });
  try {
    const client = new RevenueClient({ apiKey: "ik", baseUrl: api.url, cidPartnerKey: "p".repeat(32) });
    const err = await client.linkCid("cid_1").catch((e) => e);
    assert.ok(err instanceof RevenueError);
    assert.equal(err.status, 307);
    assert.deepEqual(leaked, []);
  } finally { stop(api.server); stop(other.server); }
});

test("gives up on a revenue API that never answers", { timeout: 5000 }, async () => {
  const silent = await serve(() => {});
  const stalled = await serve((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.write("{"); });
  try {
    for (const { url } of [silent, stalled]) {
      // The limit also applies to clients derived from this one.
      const client = new RevenueClient({ baseUrl: url, timeoutMs: 100 }).withApiKey("ik");
      const err = await client.entitlements().catch((e) => e);
      assert.equal(err?.name, "TimeoutError");
    }
  } finally { stop(silent.server); stop(stalled.server); }
});

test("a success status without a JSON object is an error, not an empty result", async () => {
  for (const body of ["<html>maintenance</html>", "", "null"]) {
    const client = new RevenueClient({ apiKey: "ik", fetch: async () => new Response(body, { status: 200 }) });
    const err = await client.portal().catch((e) => e);
    assert.ok(err instanceof RevenueError, JSON.stringify(body));
    assert.equal(err.status, 502);
    assert.equal(err.code, "bad_response");
  }
});
