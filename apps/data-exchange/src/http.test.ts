import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DATA_LICENSING, DataExchange } from "@infinitum/data-exchange";
import { createHandler, MAX_BODY_BYTES } from "./http.ts";

const TOKEN = "test-token-not-a-real-secret";

const dataset = {
  cid: "owner-1",
  product: "spectre",
  title: "Usage",
  description: "Aggregated usage",
  schema: "{}",
  sizeEstimate: 10,
  privacyLevel: "aggregated",
  licenseTerms: "CDAT-commercial-1y",
  priceUsd: 100,
  scopes: ["usage_metrics"],
};

async function start(t: TestContext, apiToken: string | undefined = TOKEN) {
  const dx = new DataExchange();
  const server = createServer(createHandler({ dx, apiToken }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown, auth: string | null = `Bearer ${TOKEN}`) => {
    const res = await fetch(base + path, {
      method,
      headers: auth ? { authorization: auth } : {},
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { dx, call };
}

const consent = (dx: DataExchange) =>
  dx.consent.grant({ cid: "owner-1", product: "spectre", scopes: ["usage_metrics"], purpose: DATA_LICENSING });

const PRIVATE_ROUTES = [
  ["POST", "/datasets"],
  ["POST", "/sell"],
  ["GET", "/sales"],
  ["GET", "/cdat"],
  ["GET", "/cdat/cdat_1"],
  ["GET", "/payouts/owner-1"],
  ["POST", "/payouts/sale_1/settle"],
] as const;

test("private routes reject a missing or wrong token", async (t) => {
  const { call } = await start(t);
  for (const [method, path] of PRIVATE_ROUTES) {
    for (const auth of [null, "Bearer wrong", TOKEN]) {
      const res = await call(method, path, undefined, auth);
      assert.equal(res.status, 401, `${method} ${path} with ${auth}`);
    }
  }
});

test("private routes stay closed when no token is configured", async (t) => {
  for (const unset of ["", "   "]) {
    const { call } = await start(t, unset);
    for (const [method, path] of PRIVATE_ROUTES) {
      assert.equal((await call(method, path, undefined, "Bearer ")).status, 503, `${method} ${path}`);
    }
    assert.equal((await call("GET", "/datasets", undefined, null)).status, 200);
    assert.equal((await call("GET", "/health", undefined, null)).status, 200);
  }
});

test("a listing can be sold and its payout settled once", async (t) => {
  const { dx, call } = await start(t);
  await consent(dx);
  const listed = await call("POST", "/datasets", dataset);
  assert.equal(listed.status, 200);
  assert.equal((await call("GET", "/datasets", undefined, null)).body.length, 1);

  const sold = await call("POST", "/sell", { datasetId: listed.body.dataset.id, buyerId: "broker-1", amountUsd: 100 });
  assert.equal(sold.status, 200);
  assert.equal(sold.body.sale.userShareUsd, 85);

  const settle = `/payouts/${sold.body.sale.id}/settle`;
  assert.equal((await call("POST", settle)).status, 200);
  assert.equal((await call("POST", settle)).status, 404);
});

test("packaging without consent is refused", async (t) => {
  const { call } = await start(t);
  const res = await call("POST", "/datasets", dataset);
  assert.deepEqual(res, { status: 403, body: { error: "consent_required" } });
});

test("bad input gets a 400 and changes nothing", async (t) => {
  const { dx, call } = await start(t);
  await consent(dx);
  for (const body of [
    "not json",
    "null",
    "[]",
    { ...dataset, cid: "" },
    { ...dataset, product: "toString" },
    { ...dataset, privacyLevel: "raw" },
    { ...dataset, priceUsd: -1 },
    { ...dataset, sizeEstimate: "10" },
    { ...dataset, scopes: "usage_metrics" },
  ]) {
    assert.equal((await call("POST", "/datasets", body)).status, 400, JSON.stringify(body));
  }
  for (const body of [
    { datasetId: "ds_1", amountUsd: 1 },
    { datasetId: "ds_1", buyerId: "b", amountUsd: "1" },
    { datasetId: "ds_1", buyerId: "b", amountUsd: 1, licenseeAddress: "nope" },
    { datasetId: "ds_1", buyerId: "b", amountUsd: 0.001 },
    { datasetId: "ds_1", buyerId: "b", amountUsd: 1e300 },
  ]) {
    assert.equal((await call("POST", "/sell", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call("GET", "/cdat/%E0%A4%A")).status, 400);
  assert.equal(dx.catalog.list().length, 0);
});

test("selling an unknown dataset is a 404", async (t) => {
  const { call } = await start(t);
  const res = await call("POST", "/sell", { datasetId: "ds_none", buyerId: "b", amountUsd: 1 });
  assert.equal(res.status, 404);
});

test("oversized bodies are refused", async (t) => {
  const { call } = await start(t);
  const res = await call("POST", "/sell", "x".repeat(MAX_BODY_BYTES + 1));
  assert.equal(res.status, 413);
});

test("internal errors are not echoed to the caller", async (t) => {
  const { dx, call } = await start(t);
  dx.marketplace.listSales = () => {
    throw new Error("EACCES: /private/path/exchange.json");
  };
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await call("GET", "/sales"), { status: 500, body: { error: "internal error" } });
});
