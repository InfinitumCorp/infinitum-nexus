import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./test-harness.ts";
import type { OutgoingMessage, MessageProvider } from "../core/messaging.ts";

describe("+SPCTR trigger links", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let me: { cookie: string; cid: string };
  const sms: OutgoingMessage[] = [];
  const smsProvider: MessageProvider = { name: "test-sms", channel: "sms", send: async (m) => { sms.push(m); return { providerId: `s${sms.length}` }; } };
  let ana = "";
  let link: { id: string; slug: string; address: string } = { id: "", slug: "", address: "" };
  /** Open a tracked address on the test server without following the redirect. */
  const open = async (address: string) => {
    const u = new URL(address);
    const res = await fetch(h.base + u.pathname + u.search, { redirect: "manual" });
    return { status: res.status, location: res.headers.get("location") };
  };
  const tagsOf = async (id: string) => (await h.call("GET", "/api/crm/contacts", undefined, me.cookie)).body.contacts.find((c: { id: string }) => c.id === id).tags ?? [];

  before(async () => {
    h = await harness({ providers: { sms: smsProvider } });
    me = await h.signUp("lio");
    ana = (await h.call("POST", "/api/contacts", { name: "Ana Petrova", phone: "+1 415 555 0101" }, me.cookie)).body.id;
  });
  after(() => h.close());

  it("validates and creates a link with a short slug", async () => {
    assert.equal((await h.call("POST", "/api/crm/links", { name: "x", url: "javascript:alert(1)" }, me.cookie)).status, 400);
    assert.equal((await h.call("POST", "/api/crm/links", { name: "x", url: "not a url" }, me.cookie)).status, 400);
    assert.equal((await h.call("POST", "/api/crm/links", { url: "https://example.com" }, me.cookie)).status, 400);
    const r = await h.call("POST", "/api/crm/links", { name: "Spring offer", url: "https://shop.example/spring", tag: "Clicked Spring" }, me.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    link = r.body;
    assert.match(link.slug, /^[a-z0-9]{8}$/);
    assert.equal(r.body.tag, "clicked-spring");
    assert.equal(link.address, `http://localhost/api/public/go/${link.slug}`);
  });

  it("gives each person their own address; a click tags them, starts automations once, and redirects", async () => {
    await h.call("POST", "/api/crm/workflows", { name: "Clicked", trigger: { type: "link.clicked", linkId: link.id }, steps: [{ type: "create_task", summary: "Call {{first_name}} about the offer" }] }, me.cookie);
    const m = await h.call("POST", `/api/crm/conversations/${ana}`, { channel: "sms", body: `Hi {{first_name}}, see {{link.${link.slug}}} and {{link.zzzzzzzz}}` }, me.cookie);
    assert.equal(m.status, 200, JSON.stringify(m.body));
    const sent = sms[0]!.body;
    assert.match(sent, new RegExp(`^Hi Ana, see http://localhost/api/public/go/${link.slug}\\?c=[A-Za-z0-9_-]{20} and$`), "unknown links are left out");
    const address = sent.split(" ")[3]!;
    const again = await h.call("POST", `/api/crm/conversations/${ana}`, { channel: "sms", body: `{{link.${link.slug}}}` }, me.cookie);
    assert.equal(sms[1]!.body, address, "the same person keeps the same address");
    assert.equal(again.status, 200);

    const r = await open(address);
    assert.deepEqual([r.status, r.location], [302, "https://shop.example/spring"]);
    assert.deepEqual(await tagsOf(ana), ["clicked-spring"]);
    await open(address);
    const tasks = h.crm.list("activities", me.cid).filter((a) => a.kind === "task");
    assert.deepEqual(tasks.map((t) => t.summary), ["Call Ana about the offer"], "automation runs on the first click only");

    const clicks = (await h.call("GET", `/api/crm/links/${link.id}/clicks`, undefined, me.cookie)).body;
    assert.deepEqual(clicks.map((c: { name: string; clicks: number }) => [c.name, c.clicks]), [["Ana Petrova", 2]]);
    const list = (await h.call("GET", "/api/crm/links", undefined, me.cookie)).body;
    assert.deepEqual([list[0].clicks, list[0].people], [2, 1]);
  });

  it("anonymous and bad clicks only count; unknown links are 404", async () => {
    const anon = await open(`http://localhost/api/public/go/${link.slug}`);
    assert.equal(anon.status, 302);
    const forged = await open(`http://localhost/api/public/go/${link.slug}?c=${"A".repeat(20)}`);
    assert.equal(forged.status, 302);
    assert.equal((await h.call("GET", "/api/crm/links", undefined, me.cookie)).body[0].clicks, 4);
    assert.equal((await open("http://localhost/api/public/go/nope")).status, 404);
    assert.equal((await open("http://localhost/api/public/go/abcdefgh")).status, 404);
  });

  it("keeps links to their workspace and removes clicks with the link", async () => {
    const sam = await h.signUp("sam");
    assert.deepEqual((await h.call("GET", "/api/crm/links", undefined, sam.cookie)).body, []);
    assert.equal((await h.call("GET", `/api/crm/links/${link.id}/clicks`, undefined, sam.cookie)).status, 404);
    assert.equal((await h.call("POST", "/api/crm/workflows", { name: "x", trigger: { type: "link.clicked", linkId: link.id }, steps: [{ type: "note", text: "x" }] }, sam.cookie)).status, 400);
    assert.equal((await h.call("DELETE", `/api/crm/links/${link.id}`, undefined, sam.cookie)).status, 404);
    assert.equal((await h.call("DELETE", `/api/crm/links/${link.id}`, undefined, me.cookie)).status, 200);
    assert.equal(h.crm.list("linkVisits", me.cid).length, 0);
    const ledger = JSON.stringify((await h.ledger.entries()).map((e) => e.payload));
    assert.ok(!ledger.includes("shop.example"), "destinations stay off the ledger");
  });
});
