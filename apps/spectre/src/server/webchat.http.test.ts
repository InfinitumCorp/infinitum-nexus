import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./test-harness.ts";

describe("+SPCTR web chat", () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let me: { cookie: string; cid: string };
  let key = "";
  const send = (body: Record<string, unknown>, k = key) => h.call("POST", `/api/public/chat/${k}`, body);

  before(async () => { h = await harness(); me = await h.signUp("cleo"); });
  after(() => h.close());

  it("is off until turned on, and gets a public key", async () => {
    const s0 = (await h.call("GET", "/api/crm/webchat", undefined, me.cookie)).body;
    assert.deepEqual([s0.enabled, s0.key], [false, ""]);
    const s = await h.call("PUT", "/api/crm/webchat", { title: "Talk to Northwind", tags: ["Web Chat"] }, me.cookie);
    key = s.body.key;
    assert.match(key, /^[A-Za-z0-9_-]{16}$/);
    assert.equal((await h.call("GET", `/api/public/chat/${key}`)).status, 404, "still off");
    await h.call("PUT", "/api/crm/webchat", { enabled: true }, me.cookie);
    const p = await h.call("GET", `/api/public/chat/${key}`);
    assert.deepEqual(p.body, { title: "Talk to Northwind", greeting: "Hi! Leave a message and we'll get back to you by email or text." });
  });

  it("validates, then files the message in Conversations on a new contact", async () => {
    await h.call("POST", "/api/crm/workflows", { name: "New chat lead", trigger: { type: "tag.added", tag: "web-chat" }, steps: [{ type: "create_task", summary: "Answer {{first_name}}'s chat" }] }, me.cookie);
    for (const b of [{ email: "a@a.example", message: "hi" }, { name: "Ana", message: "hi" }, { name: "Ana", email: "nope", message: "hi" }, { name: "Ana", email: "ana@a.example", message: " " }]) {
      assert.equal((await send(b)).status, 400, JSON.stringify(b));
    }
    const r = await send({ name: "Ana Petrova", email: "Ana@A.example", message: "Do you ship to Kazakhstan?" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.message, "Thanks, Ana! We got your message and will reply by email.");
    const threads = (await h.call("GET", "/api/crm/conversations", undefined, me.cookie)).body.threads;
    assert.equal(threads.length, 1);
    assert.equal(threads[0].unread, 1);
    const t = (await h.call("GET", `/api/crm/conversations/${threads[0].contactId}`, undefined, me.cookie)).body;
    const c = h.crm.store.contacts.get(threads[0].contactId)!;
    assert.deepEqual([c.email, c.source, c.tags], ["ana@a.example", "webchat", ["web-chat"]]);
    assert.deepEqual([t.messages[0].channel, t.messages[0].direction, t.messages[0].body], ["chat", "in", "Do you ship to Kazakhstan?"]);
    assert.ok(h.crm.list("activities", me.cid).some((a) => a.summary === "Answer Ana's chat"), "the new tag started the automation");
    const ledger = JSON.stringify((await h.ledger.entries()).map((e) => e.payload));
    assert.ok(!ledger.includes("Kazakhstan"), "chat text stays off the ledger");
  });

  it("matches returning visitors, ignores bots, respects opt-outs and new keys", async () => {
    assert.equal((await send({ name: "Ana P", email: "ana@a.example", phone: "+1 415 555 0101", message: "Also, prices?" })).status, 200);
    const contacts = (await h.call("GET", "/api/contacts", undefined, me.cookie)).body;
    assert.equal(contacts.length, 1, "same person, same contact");
    assert.equal(h.crm.store.contacts.get(contacts[0].id)!.phone, "+1 415 555 0101");
    assert.equal((await send({ name: "Bot", email: "b@b.example", message: "spam", website: "http://spam" })).status, 200);
    assert.equal((await h.call("GET", "/api/contacts", undefined, me.cookie)).body.length, 1, "honeypot hits are dropped");
    await h.call("POST", `/api/contacts/${contacts[0].id}/opt-out`, {}, me.cookie);
    const r = await send({ name: "Ana", email: "ana@a.example", message: "hello again" });
    assert.match(r.body.message, /asked not to be contacted/);
    const old = key;
    key = (await h.call("PUT", "/api/crm/webchat", { newKey: true }, me.cookie)).body.key;
    assert.notEqual(key, old);
    assert.equal((await h.call("GET", `/api/public/chat/${old}`)).status, 404, "old links stop working");
  });

  it("keeps chats to their workspace", async () => {
    const sam = await h.signUp("sam");
    assert.equal((await h.call("GET", "/api/crm/conversations", undefined, sam.cookie)).body.threads.length, 0);
    assert.equal((await h.call("GET", "/api/crm/webchat", undefined, sam.cookie)).body.enabled, false);
  });
});
