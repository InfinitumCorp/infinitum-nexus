import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { SurveillanceService, type ServiceOptions } from "./service.ts";
import { createPacket } from "./packet.ts";

const OWNER = "cid:http";
const TOKEN = "test-token";

async function start(t: TestContext, o: Partial<ServiceOptions> = {}) {
  const service = new SurveillanceService({ owner: OWNER, product: "veil", ...o });
  const server = service.listen(0);
  t.after(() => service.close());
  await once(server, "listening");
  const { address, port } = server.address() as AddressInfo;
  const post = async (path: string, body?: string, key: string | null = TOKEN) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: key === null ? {} : { authorization: `Bearer ${key}` },
      body,
    });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  return { service, address, port, post };
}

const WRITE_ROUTES = ["/v1/consent", "/v1/push", "/v1/watcher", "/v1/coin"];

test("service http: binds loopback and leaves only health open", async (t) => {
  const { address, port, post } = await start(t, { token: TOKEN });
  assert.equal(address, "127.0.0.1");
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  for (const path of WRITE_ROUTES) {
    assert.equal((await post(path, "{}", null)).status, 401, path);
    assert.equal((await post(path, "{}", "wrong")).status, 401, path);
  }
  assert.equal((await post("/v1/nope", "{}")).status, 404);
});

test("service http: without a token only a minted key opens the write routes", async (t) => {
  const { service, post } = await start(t);
  for (const path of WRITE_ROUTES) assert.equal((await post(path, "{}")).status, 503, path);
  assert.equal(service.monitor.consent.forOwner(OWNER).length, 0);
  const { key } = service.guard_for();
  assert.equal((await post("/v1/push", '{"packets":[]}', key)).status, 200);
});

test("service http: push keeps only well-formed packets of this owner", async (t) => {
  const { service, post } = await start(t, { token: TOKEN });
  const mine = createPacket(OWNER, "text/plain", "abc");
  const theirs = createPacket("cid:other", "text/plain", "abc");
  const r = await post("/v1/push", JSON.stringify({ packets: [mine, theirs, null, { id: "hrv_bad" }] }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.accepted, [mine.id]);
  assert.deepEqual(r.body.rejected.map((x: { id: string }) => x.id), [theirs.id, "", "hrv_bad"]);
  assert.deepEqual(service.list().map((p) => p.id), [mine.id]);
  assert.equal(service.monitor.silo.count("cid:other"), 0);
});

test("service http: bad input is refused with a plain reason", async (t) => {
  const { post } = await start(t, { token: TOKEN });
  const cases: [string, string, number][] = [
    ["/v1/coin", "{not json", 400],
    ["/v1/coin", "[]", 400],
    ["/v1/coin", "{}", 400],
    ["/v1/consent", '{"product":"nope"}', 400],
    ["/v1/consent", '{"scopes":["everything"]}', 400],
    ["/v1/push", '{"packets":{}}', 400],
    ["/v1/coin", JSON.stringify({ id: "x".repeat(70_000) }), 413],
  ];
  for (const [path, body, status] of cases) assert.equal((await post(path, body)).status, status, `${path} ${body.slice(0, 40)}`);
  assert.equal((await post("/v1/consent", '{"scopes":["export","location"]}')).status, 200);
  assert.equal((await post("/v1/coin", '{"id":"hrv_1"}')).body.kind, "accepted");
});

test("service http: an unparsable request target does not stop the service", async (t) => {
  const { port } = await start(t, { token: TOKEN });
  const status = await new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path: "//" }, (res) => resolve(res.resume().statusCode)).on("error", reject).end();
  });
  assert.equal(status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
});

test("service http: watcher secrets are fresh each time", async (t) => {
  const { post } = await start(t, { token: TOKEN });
  const a = (await post("/v1/watcher")).body;
  const b = (await post("/v1/watcher")).body;
  assert.match(a.secret, /^[\w-]{24}$/);
  assert.notEqual(a.secret, b.secret);
});
