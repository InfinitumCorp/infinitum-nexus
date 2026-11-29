import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./test-harness.ts";
import type { OutgoingMessage, MessageProvider } from "../core/messaging.ts";

describe("+SPCTR custom values", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let me: { cookie: string; cid: string };
  const sms: OutgoingMessage[] = [];
  const smsProvider: MessageProvider = { name: "test-sms", channel: "sms", send: async (m) => { sms.push(m); return { providerId: `s${sms.length}` }; } };
  let ana = "";
  let phoneId = "";

  before(async () => {
    h = await harness({ providers: { sms: smsProvider } });
    me = await h.signUp("vic");
    ana = (await h.call("POST", "/api/contacts", { name: "Ana Petrova", phone: "+1 415 555 0101" }, me.cookie)).body.id;
  });
  after(() => h.close());

  it("validates keys and values and keeps keys unique", async () => {
    for (const b of [{ key: "", value: "x" }, { key: "1st", value: "x" }, { key: "a.b", value: "x" }, { key: "ok", value: " " }]) {
      assert.equal((await h.call("POST", "/api/crm/custom-values", b, me.cookie)).status, 400, JSON.stringify(b));
    }
    const r = await h.call("POST", "/api/crm/custom-values", { key: "Office Phone", value: "+1 415 555 0000" }, me.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.key, "office_phone");
    phoneId = r.body.id;
    assert.equal((await h.call("POST", "/api/crm/custom-values", { key: "office_phone", value: "y" }, me.cookie)).status, 400);
    await h.call("POST", "/api/crm/custom-values", { key: "booking_link2", value: "https://cal.example/ana" }, me.cookie);
    assert.deepEqual((await h.call("GET", "/api/crm/custom-values", undefined, me.cookie)).body.map((v: { key: string }) => v.key), ["booking_link2", "office_phone"]);
  });

  it("fills messages and automation tasks; edits apply everywhere", async () => {
    await h.call("POST", `/api/crm/conversations/${ana}`, { channel: "sms", body: "Hi {{first_name}}, call {{custom.office_phone}} or book {{ custom.booking_link2 }}{{custom.nope}}." }, me.cookie);
    assert.equal(sms.at(-1)!.body, "Hi Ana, call +1 415 555 0000 or book https://cal.example/ana.");
    await h.call("PATCH", `/api/crm/custom-values/${phoneId}`, { value: "+1 415 555 9999" }, me.cookie);
    await h.call("POST", `/api/crm/conversations/${ana}`, { channel: "sms", body: "{{custom.office_phone}}" }, me.cookie);
    assert.equal(sms.at(-1)!.body, "+1 415 555 9999");
    await h.call("POST", "/api/crm/workflows", { name: "VIP", trigger: { type: "tag.added", tag: "vip" }, steps: [{ type: "create_task", summary: "Call {{first_name}} from {{custom.office_phone}}" }] }, me.cookie);
    await h.call("POST", `/api/crm/contacts/${ana}/tags`, { add: ["vip"] }, me.cookie);
    assert.ok(h.crm.list("activities", me.cid).some((a) => a.summary === "Call Ana from +1 415 555 9999"));
  });

  it("deletes, and keeps values to their workspace", async () => {
    const sam = await h.signUp("sam");
    assert.deepEqual((await h.call("GET", "/api/crm/custom-values", undefined, sam.cookie)).body, []);
    assert.equal((await h.call("PATCH", `/api/crm/custom-values/${phoneId}`, { value: "z" }, sam.cookie)).status, 404);
    assert.equal((await h.call("DELETE", `/api/crm/custom-values/${phoneId}`, undefined, sam.cookie)).status, 404);
    assert.equal((await h.call("DELETE", `/api/crm/custom-values/${phoneId}`, undefined, me.cookie)).status, 200);
    await h.call("POST", `/api/crm/conversations/${ana}`, { channel: "sms", body: "x{{custom.office_phone}}" }, me.cookie);
    assert.equal(sms.at(-1)!.body, "x");
    const ledger = JSON.stringify((await h.ledger.entries()).map((e) => e.payload));
    assert.ok(!ledger.includes("cal.example"), "values stay off the ledger");
  });
});
