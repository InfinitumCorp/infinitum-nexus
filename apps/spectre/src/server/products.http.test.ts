import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./test-harness.ts";

describe("+SPCTR products", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let me: { cookie: string; cid: string };
  before(async () => { h = await harness(); me = await h.signUp("pia"); });
  after(() => h.close());

  it("validates, lists by name, edits and archives", async () => {
    for (const b of [{ priceCents: 100, currency: "USD" }, { name: "x", priceCents: 1.5, currency: "USD" }, { name: "x", priceCents: -1, currency: "USD" }, { name: "x", priceCents: 100, currency: "XYZ" }]) {
      assert.equal((await h.call("POST", "/api/crm/products", b, me.cookie)).status, 400, JSON.stringify(b));
    }
    const seat = (await h.call("POST", "/api/crm/products", { name: "Seat", priceCents: 2500, currency: "eur", unit: "per month" }, me.cookie)).body;
    assert.deepEqual([seat.currency, seat.unit, seat.archived], ["EUR", "per month", false]);
    const setup = (await h.call("POST", "/api/crm/products", { name: "Onboarding", priceCents: 150000, currency: "EUR", description: "Two workshops" }, me.cookie)).body;
    assert.deepEqual((await h.call("GET", "/api/crm/products", undefined, me.cookie)).body.map((p: { name: string }) => p.name), ["Onboarding", "Seat"]);
    const ed = (await h.call("PATCH", `/api/crm/products/${seat.id}`, { priceCents: 3000, unit: "" }, me.cookie)).body;
    assert.deepEqual([ed.priceCents, ed.unit, ed.name], [3000, undefined, "Seat"]);
    await h.call("PATCH", `/api/crm/products/${setup.id}`, { archived: true }, me.cookie);
    assert.deepEqual((await h.call("GET", "/api/crm/products", undefined, me.cookie)).body.map((p: { name: string }) => p.name), ["Seat"]);
    assert.deepEqual((await h.call("GET", "/api/crm/products?archived=1", undefined, me.cookie)).body.map((p: { name: string }) => p.name), ["Seat", "Onboarding"]);
  });

  it("keeps products to their workspace", async () => {
    const id = (await h.call("GET", "/api/crm/products", undefined, me.cookie)).body[0].id;
    const sam = await h.signUp("sam");
    assert.deepEqual((await h.call("GET", "/api/crm/products", undefined, sam.cookie)).body, []);
    assert.equal((await h.call("GET", `/api/crm/products/${id}`, undefined, sam.cookie)).status, 404);
    assert.equal((await h.call("PATCH", `/api/crm/products/${id}`, { priceCents: 1 }, sam.cookie)).status, 404);
  });
});
