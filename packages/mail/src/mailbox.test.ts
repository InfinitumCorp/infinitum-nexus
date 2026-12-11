import assert from "node:assert/strict";
import { test } from "node:test";
import { isE2E, listThreads, unreadInBox } from "./logic.ts";
import { Mailbox } from "./mailbox.ts";

test("seed inbox has four unread threads and keeps VYRAL starred", async () => {
  const mail = new Mailbox();
  assert.equal(unreadInBox(mail.messages, "inbox"), 4);
  const rows = listThreads(mail.messages, "inbox", "", false);
  assert.equal(rows[0]?.subject, "VYRAL London — hold the forecast");
  assert.equal(rows[0]?.starred, true);
});

test("mail inside Cumulus is end-to-end and mail to VYRAL is not", async () => {
  const mail = new Mailbox();
  const leah = mail.messages.find((message) => message.id === "m-leah-1");
  const priya = mail.messages.find((message) => message.id === "m-priya-1");
  assert.ok(leah && isE2E(leah));
  assert.ok(priya && !isE2E(priya));
});

test("sending drops the draft and files the note under sent", async () => {
  const mail = new Mailbox();
  const sent = mail.send({
    to: "leah@cumuluscloud.app",
    subject: "Notes received",
    body: "Got the Drive note.",
    draftId: "m-draft-1",
    now: "2026-11-05T13:00:00.000Z",
  });
  assert.equal(sent.ok, true);
  assert.equal(mail.messages.some((message) => message.id === "m-draft-1"), false);
  assert.equal(mail.messages.find((message) => message.folder === "sent" && message.subject === "Notes received")?.labels[0], "Personal");
  assert.equal(mail.messages.find((message) => message.subject === "Notes received")?.delivery?.[0]?.status, "inside");
});

test("an external Cc is not labeled Personal", async () => {
  const mail = new Mailbox();
  const sent = mail.send({
    to: "leah@cumuluscloud.app",
    cc: "priya.shah@vyral.example",
    subject: "Shared note",
    body: "Copying Priya.",
  });
  assert.equal(sent.ok, true);
  const message = mail.messages.find((item) => item.subject === "Shared note");
  assert.equal(message?.labels[0], "External");
  assert.deepEqual(message?.delivery?.map((hop) => hop.status), ["inside", "outbound"]);
});

test("a bad address is refused", async () => {
  const mail = new Mailbox();
  const sent = mail.send({ to: "not-an-email", subject: "Hi", body: "Hi" });
  assert.equal(sent.ok, false);
});

test("two sends with the same timestamp get distinct ids", async () => {
  const mail = new Mailbox();
  const at = "2026-11-05T13:00:00.000Z";
  const first = mail.send({ to: "leah@cumuluscloud.app", subject: "One", body: "One", now: at });
  const second = mail.send({ to: "leah@cumuluscloud.app", subject: "Two", body: "Two", now: at });
  assert.ok(first.ok);
  assert.ok(second.ok);
  assert.notEqual(first.id, second.id);
  assert.ok(mail.messages.some((message) => message.id === first.id && message.subject === "One"));
  assert.ok(mail.messages.some((message) => message.id === second.id && message.subject === "Two"));
});
