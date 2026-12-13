import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { Ledger, MemoryStore } from "@infinitum/firmament";
import { allowedAutonomyFromEnv, createHandler, MAX_BODY_BYTES, performLimitFromEnv, type HandlerDeps } from "./http.ts";
import { registerDefaultInstruments } from "./instruments.ts";

process.env.ARCHITECT_RESEARCH_FIXTURE = "1";
registerDefaultInstruments();

async function withServer(deps: Partial<HandlerDeps>, run: (origin: string, port: number) => Promise<void>) {
  const server = createServer(createHandler({ ledger: new Ledger(new MemoryStore()), ...deps }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, port);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function post(origin: string, body: unknown, type = "application/json") {
  return fetch(`${origin}/api/perform`, {
    method: "POST",
    headers: { "content-type": type },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("performs a rehearsal by default and records evidence", async () => {
  await withServer({}, async (origin) => {
    const res = await post(origin, { intent: "hello" });
    assert.equal(res.status, 200);
    const body = await res.json() as any;
    assert.equal(body.score.autonomy, "rehearsal");
    assert.equal(body.performance.verified, true);
    const status = await (await fetch(`${origin}/api/status`)).json() as any;
    assert.equal(status.ledgerEntries, 1);
  });
});

test("rejects bad input without running or echoing parser errors", async () => {
  await withServer({}, async (origin) => {
    for (const body of ["{nope", "[]", "null", {}, { intent: "  " }, { intent: 7 }, { intent: "x".repeat(16_001) }, { intent: "a", autonomy: "root" }, { intent: "a", allowedAutonomy: "autopilot" }, { intent: "a", allowedAutonomy: ["root"] }]) {
      const res = await post(origin, body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
      assert.match((await res.json() as any).error, /^(bad request|intent is required|autonomy is invalid)$/);
    }
    assert.equal((await post(origin, { intent: "a" }, "text/plain")).status, 415);
    const status = await (await fetch(`${origin}/api/status`)).json() as any;
    assert.equal(status.ledgerEntries, 0);
  });
});

test("rejects an oversized body", async () => {
  await withServer({}, async (origin) => {
    const res = await post(origin, { intent: "a", pad: "x".repeat(MAX_BODY_BYTES) });
    assert.equal(res.status, 413);
  });
});

test("a request cannot widen the operator's autonomy limit", async () => {
  await withServer({ allowedAutonomy: allowedAutonomyFromEnv("rehearsal") }, async (origin) => {
    const res = await post(origin, { intent: "a", autonomy: "autopilot", allowedAutonomy: ["autopilot"] });
    const body = await res.json() as any;
    assert.equal(body.performance.verified, false);
    assert.deepEqual(body.performance.results, []);
    const status = await (await fetch(`${origin}/api/status`)).json() as any;
    assert.deepEqual(status.autonomyLevels, ["rehearsal"]);
  });
});

test("a request can narrow the autonomy limit", async () => {
  await withServer({}, async (origin) => {
    const res = await post(origin, { intent: "a", autonomy: "autopilot", allowedAutonomy: ["rehearsal"] });
    assert.equal((await res.json() as any).performance.verified, false);
  });
});

test("limits performances per client and resets after the window", async () => {
  let time = 1_000;
  await withServer({ performLimit: 2, now: () => time }, async (origin) => {
    assert.equal((await post(origin, { intent: "a" })).status, 200);
    // Rejected requests count too, so bad input cannot be sent without bound.
    assert.equal((await post(origin, "{nope")).status, 400);
    time += 15_000;
    const limited = await fetch(`${origin}/api/perform`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: JSON.stringify({ intent: "a" }),
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "45");
    assert.deepEqual(await limited.json(), { error: "too many requests" });
    assert.equal((await fetch(`${origin}/health`)).status, 200);
    const status = await (await fetch(`${origin}/api/status`)).json() as any;
    assert.equal(status.ledgerEntries, 1);
    time += 45_000;
    assert.equal((await post(origin, { intent: "a" })).status, 200);
  });
});

test("the rate limit is configurable and rejects nonsense", async () => {
  assert.equal(performLimitFromEnv(undefined), 60);
  assert.equal(performLimitFromEnv("0"), 0);
  for (const bad of ["-1", "1.5", "lots"]) assert.throws(() => performLimitFromEnv(bad), /whole number/);
  await withServer({ performLimit: 0 }, async (origin) => {
    for (let i = 0; i < 3; i++) assert.equal((await post(origin, { intent: "a" })).status, 200);
  });
});

test("unknown configured autonomy refuses to start", () => {
  assert.throws(() => allowedAutonomyFromEnv("rehearsal,god"), /unknown level/);
  assert.equal(allowedAutonomyFromEnv(undefined).size, 3);
});

test("internal failures return a generic error", async () => {
  const ledger = { entries: async () => { throw new Error("secret path /srv/ledger"); } } as unknown as Ledger;
  await withServer({ ledger }, async (origin) => {
    const res = await fetch(`${origin}/api/status`);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: "unavailable" });
  });
});

test("a hostile Host header or request target does not crash the server", async () => {
  await withServer({}, async (origin, port) => {
    const raw = (path: string, host: string) => new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(await raw("/health", "bad host:::"), 200);
    assert.equal(await raw("//", "x"), 400);
    assert.equal((await fetch(`${origin}/health`)).status, 200);
  });
});
