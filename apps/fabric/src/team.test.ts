import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { FabricIdentity } from "./auth.ts";
import { FabricServiceError, touchUser } from "./service.ts";
import { FabricStore } from "./store.ts";
import { TeamService, broadcasts, dueDate, imageType, nextRun, parseIceServers, parseQuery, parseReminder, quietUntil, type TeamEvent } from "./team.ts";

const ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
function person(n: number, username: string): FabricIdentity {
  const hex = String(n).repeat(8).slice(0, 8);
  return { sub: `${hex}-1111-4111-8111-111111111111`, issuer: ISSUER, username, email: null, name: username[0]!.toUpperCase() + username.slice(1), expiresAt: 0 };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "fabric-team-"));
  const path = join(dir, "fabric.sqlite");
  const store = new FabricStore(path);
  let now = Date.parse("2026-11-12T10:00:00.000Z");
  const events: { subs: string[]; event: TeamEvent }[] = [];
  const team = new TeamService(store, randomBytes(32), { publish: (subs, event) => events.push({ subs, event }), clock: () => new Date(now) });
  const alice = person(1, "alice");
  const bob = person(2, "bob");
  const cara = person(3, "cara");
  const dan = person(4, "dan");
  for (const p of [alice, bob, cara, dan]) touchUser(store, p);
  return {
    dir, path, store, team, events, alice, bob, cara, dan,
    advance(ms: number) { now += ms; },
    close() { store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

const status = (code: number) => (e: unknown) => e instanceof FabricServiceError && e.status === code;

test("workspaces, invites, default channels, channels and permissions", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme Robotics");
    assert.equal(ws.slug, "acme-robotics");
    assert.equal(ws.role, "owner");
    assert.equal(t.team.createWorkspace(t.alice, "Acme Robotics").slug, "acme-robotics-2");
    assert.throws(() => t.team.sidebar(t.bob, ws.id), status(404));
    assert.throws(() => t.team.joinWorkspace(t.bob, "nope-nope-nope"), status(404));
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const bar = t.team.sidebar(t.bob, ws.id);
    assert.deepEqual(bar.channels.map((c) => c.name), ["general", "random"]);

    const eng = t.team.createChannel(t.alice, ws.id, { name: "Eng Team", topic: "Build things" });
    assert.equal(eng.name, "eng-team");
    assert.throws(() => t.team.createChannel(t.bob, ws.id, { name: "eng-team" }), status(409));
    assert.throws(() => t.team.send(t.bob, eng.id, { text: "hi" }), status(403));
    t.team.joinChannel(t.bob, eng.id);
    t.team.send(t.bob, eng.id, { text: "hi" });

    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true, members: ["bob"] });
    assert.throws(() => t.team.list(t.cara, secret.id), status(404));
    assert.throws(() => t.team.joinChannel(t.cara, secret.id), status(404));
    assert.equal(t.team.browseChannels(t.cara, ws.id).some((c) => c.name === "secret"), false);
    assert.equal(t.team.browseChannels(t.bob, ws.id).some((c) => c.name === "secret"), true);

    assert.throws(() => t.team.updateChannel(t.bob, eng.id, { name: "renamed" }), status(403));
    t.team.updateChannel(t.bob, eng.id, { topic: "Ship it" });
    assert.equal(t.team.getChannel(t.cara, eng.id).topic, "Ship it");
    t.team.archiveChannel(t.alice, eng.id, true);
    assert.throws(() => t.team.send(t.bob, eng.id, { text: "late" }), status(400));
    assert.throws(() => t.team.archiveChannel(t.alice, bar.channels[0]!.id, true), status(400));

    assert.throws(() => t.team.removeMember(t.bob, ws.id, "cara"), status(403));
    t.team.setRole(t.alice, ws.id, "bob", "admin");
    t.team.removeMember(t.bob, ws.id, "cara");
    assert.throws(() => t.team.sidebar(t.cara, ws.id), status(404));
    assert.throws(() => t.team.joinWorkspace(t.cara, ws.inviteCode), status(403));
    assert.throws(() => t.team.setRole(t.alice, ws.id, "alice", "member"), status(400));
  } finally {
    t.close();
  }
});

test("messages are sealed; threads, reactions, edits, deletes, pins and saved items work", () => {
  const t = setup();
  const phrase = `sealed-${randomBytes(6).toString("hex")}`;
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const sent = t.team.send(t.alice, general.id, { text: `${phrase} hello @bob` }).message!;
    assert.deepEqual(sent.mentions, [t.bob.sub]);
    let bobBar = t.team.sidebar(t.bob, ws.id).channels.find((c) => c.id === general.id)!;
    assert.equal(bobBar.unread, 1);
    assert.equal(bobBar.mentions, 1);
    t.team.markRead(t.bob, general.id);
    assert.equal(t.team.sidebar(t.bob, ws.id).channels.find((c) => c.id === general.id)!.unread, 0);
    t.team.markRead(t.bob, general.id, sent.id);
    assert.equal(t.team.sidebar(t.bob, ws.id).channels.find((c) => c.id === general.id)!.unread, 1);

    const reply = t.team.send(t.bob, general.id, { text: "a reply", parentId: sent.id }).message!;
    t.team.send(t.bob, general.id, { text: "also to channel", parentId: reply.id, alsoInChannel: true });
    const thread = t.team.thread(t.alice, sent.id);
    assert.equal(thread.replies.length, 2);
    assert.equal(thread.parent.replyCount, 2);
    assert.deepEqual(thread.parent.replyUsers, [t.bob.sub]);
    const top = t.team.list(t.alice, general.id).messages.filter((m) => m.kind === "user").map((m) => m.text);
    assert.deepEqual(top, [`${phrase} hello @bob`, "also to channel"]);
    assert.equal(t.team.threads(t.alice, ws.id)[0]?.parent.id, sent.id);
    assert.ok(t.team.activity(t.alice, ws.id).some((a) => a.kind === "reply" && a.message.id === reply.id));

    assert.equal(t.team.react(t.bob, sent.id, "👍")[0]?.count, 1);
    assert.equal(t.team.react(t.alice, sent.id, "👍")[0]?.count, 2);
    assert.equal(t.team.react(t.alice, sent.id, "👍")[0]?.count, 1);
    t.team.react(t.bob, sent.id, ":tada:");
    assert.throws(() => t.team.react(t.bob, sent.id, "<script>"), status(400));
    assert.ok(t.team.activity(t.alice, ws.id).some((a) => a.kind === "reaction" && a.emoji === "👍"));

    assert.throws(() => t.team.edit(t.bob, sent.id, "hijack"), status(403));
    const edited = t.team.edit(t.alice, sent.id, `${phrase} edited`);
    assert.ok(edited.editedAt);
    assert.deepEqual(edited.mentions, []);

    t.team.pin(t.bob, sent.id, true);
    assert.equal(t.team.pins(t.alice, general.id)[0]?.id, sent.id);
    t.team.save(t.bob, sent.id, {});
    assert.equal(t.team.saved(t.bob, ws.id)[0]?.messageId, sent.id);
    assert.equal(t.team.saved(t.alice, ws.id).length, 0);

    t.team.remove(t.bob, reply.id);
    assert.equal(t.team.thread(t.alice, sent.id).parent.replyCount, 1);
    assert.throws(() => t.team.remove(t.bob, sent.id), status(403));
    t.team.remove(t.alice, sent.id);
    const gone = t.team.list(t.alice, general.id).messages.find((m) => m.id === sent.id)!;
    assert.equal(gone.deleted, true, "a deleted parent with replies stays as a placeholder");
    assert.equal(gone.text, "");
    assert.equal(t.team.pins(t.alice, general.id).length, 0);

    t.store.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = t.path + suffix;
      if (existsSync(file)) assert.equal(readFileSync(file).includes(phrase), false);
    }
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});

test("direct and group conversations, @channel, @here and user groups notify the right people", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    for (const p of [t.bob, t.cara, t.dan]) t.team.joinWorkspace(p, ws.inviteCode);
    const dm = t.team.openConversation(t.alice, ws.id, ["bob"]);
    assert.equal(dm.kind, "dm");
    assert.equal(t.team.openConversation(t.bob, ws.id, ["@alice"]).id, dm.id);
    assert.equal(dm.name, "Bob");
    const sent = t.team.send(t.alice, dm.id, { text: "no mention needed" }).message!;
    assert.deepEqual(sent.mentions, [t.bob.sub]);
    assert.throws(() => t.team.list(t.cara, dm.id), status(404));
    const group = t.team.openConversation(t.alice, ws.id, ["bob", "cara"]);
    assert.equal(group.kind, "group");
    const self = t.team.openConversation(t.alice, ws.id, []);
    assert.match(self.name, /\(you\)/);

    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    assert.equal(t.team.send(t.alice, general.id, { text: "@channel standup" }).message!.mentions.length, 3);
    t.team.seen(t.bob.sub);
    const here = t.team.send(t.alice, general.id, { text: "@here anyone?" }).message!;
    assert.deepEqual(here.mentions, [t.bob.sub]);

    t.team.saveGroup(t.alice, ws.id, { handle: "@design", name: "Design", members: ["cara", "dan"] });
    assert.deepEqual(t.team.send(t.alice, general.id, { text: "ping @design" }).message!.mentions.sort(), [t.cara.sub, t.dan.sub].sort());
    const eng = t.team.createChannel(t.alice, ws.id, { name: "eng" });
    assert.deepEqual(t.team.send(t.alice, eng.id, { text: "hey @dan" }).notInChannel, ["dan"]);
  } finally {
    t.close();
  }
});

test("slash commands, statuses, do not disturb, scheduled messages and reminders", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    assert.equal(t.team.send(t.alice, general.id, { text: "/shrug ok" }).message!.text, "ok ¯\\_(ツ)_/¯");
    assert.equal(t.team.send(t.alice, general.id, { text: "/me waves" }).message!.text, "_waves_");
    t.team.send(t.alice, general.id, { text: "/topic Launch week" });
    assert.equal(t.team.getChannel(t.alice, general.id).topic, "Launch week");
    assert.match(t.team.send(t.alice, general.id, { text: "/help" }).ephemeral!, /\/remind/);
    assert.throws(() => t.team.send(t.alice, general.id, { text: "/nope" }), status(400));
    const dm = t.team.send(t.alice, general.id, { text: "/dm @bob psst" });
    assert.equal(t.team.list(t.bob, dm.channelId!).messages[0]?.text, "psst");

    t.team.send(t.alice, general.id, { text: "/status 🌴 On holiday" });
    let me = t.team.sidebar(t.alice, ws.id).me;
    assert.equal(me.statusEmoji, "🌴");
    assert.equal(me.statusText, "On holiday");
    t.team.send(t.alice, general.id, { text: "/dnd 30m" });
    assert.equal(t.team.sidebar(t.alice, ws.id).me.dnd, true);
    t.advance(31 * 60_000);
    me = t.team.sidebar(t.alice, ws.id).me;
    assert.equal(me.dnd, false);

    const later = new Date(Date.parse("2026-11-12T10:31:00Z") + 60 * 60_000).toISOString();
    const s = t.team.schedule(t.alice, general.id, { text: "scheduled hello", sendAt: later });
    assert.equal(t.team.scheduledList(t.alice, ws.id)[0]?.text, "scheduled hello");
    assert.throws(() => t.team.schedule(t.alice, general.id, { text: "past", sendAt: "2020-01-01" }), status(400));
    assert.match(t.team.send(t.alice, general.id, { text: "/remind me to file taxes in 2 hours" }).ephemeral!, /file taxes/);
    assert.deepEqual(t.team.tick(), { sent: 0, reminded: 0 });
    t.advance(61 * 60_000);
    assert.deepEqual(t.team.tick(), { sent: 1, reminded: 0 });
    assert.equal(t.team.list(t.bob, general.id).messages.at(-1)?.id, s.id);
    assert.equal(t.team.scheduledList(t.alice, ws.id).length, 0);
    t.advance(60 * 60_000);
    assert.deepEqual(t.team.tick(), { sent: 0, reminded: 1 });
    const act = t.team.activity(t.alice, ws.id);
    assert.equal(act[0]?.kind, "reminder");
    assert.equal(act[0]?.message.text, "Reminder: file taxes");
    assert.equal(t.team.reminders(t.alice, ws.id)[0]?.fired, true);
  } finally {
    t.close();
  }
});

test("search, files, canvases and bookmarks respect channel access", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true });
    t.team.send(t.alice, general.id, { text: "Quarterly budget review at https://example.com" });
    t.team.send(t.alice, secret.id, { text: "budget secret numbers" });
    t.team.send(t.bob, general.id, { text: "budget looks fine" });
    assert.equal(t.team.search(t.alice, ws.id, "budget").messages.length, 3);
    assert.equal(t.team.search(t.bob, ws.id, "budget").messages.length, 2);
    assert.equal(t.team.search(t.bob, ws.id, "budget from:@bob").messages.length, 1);
    assert.equal(t.team.search(t.alice, ws.id, "budget in:#secret").messages.length, 1);
    assert.equal(t.team.search(t.alice, ws.id, "has:link").messages.length, 1);
    assert.equal(t.team.search(t.alice, ws.id, '"budget review"').messages.length, 1);
    assert.equal(t.team.search(t.alice, ws.id, "general").channels[0]?.name, "general");

    const file = t.team.upload(t.alice, secret.id, { name: "plan.txt", mime: "text/plain", data: Buffer.from("the plan").toString("base64") });
    assert.throws(() => t.team.download(t.bob, file.id), status(404));
    t.team.send(t.alice, secret.id, { text: "", fileIds: [file.id] });
    assert.equal(t.team.download(t.alice, file.id).data.toString(), "the plan");
    assert.throws(() => t.team.download(t.bob, file.id), status(404));
    assert.equal(t.team.files(t.bob, ws.id).length, 0);
    assert.equal(t.team.files(t.alice, ws.id).length, 1);

    t.team.setCanvas(t.alice, general.id, "# Plan\n- ship");
    assert.equal(t.team.canvas(t.bob, general.id).text, "# Plan\n- ship");
    assert.throws(() => t.team.canvas(t.bob, secret.id), status(404));
    t.team.addBookmark(t.bob, general.id, { url: "https://docs.example.com/x" });
    assert.throws(() => t.team.addBookmark(t.bob, general.id, { url: "javascript:alert(1)" }), status(400));
    assert.equal(t.team.getChannel(t.alice, general.id).bookmarks[0]?.title, "docs.example.com");
  } finally {
    t.close();
  }
});

test("reminder and search query parsing", () => {
  const now = new Date("2026-11-12T10:00:00Z");
  assert.deepEqual(parseReminder("me to call Sam in 10 minutes", now), { text: "call Sam", at: "2026-11-12T10:10:00.000Z" });
  assert.deepEqual(parseReminder("me stand-up at 9:30", now), { text: "stand-up", at: "2026-11-13T09:30:00.000Z" });
  assert.deepEqual(parseReminder("me lunch at 1pm", now, 60), { text: "lunch", at: "2026-11-12T12:00:00.000Z" });
  assert.deepEqual(parseReminder("me pay rent tomorrow", now), { text: "pay rent", at: "2026-11-13T09:00:00.000Z" });
  assert.equal(parseReminder("bob to x in 5m", now), null);
  const q = parseQuery('roadmap "next quarter" in:#eng from:@bob has:files during:2026-11-01');
  assert.deepEqual(q.terms, ["roadmap", "next quarter"]);
  assert.equal(q.inChannel, "eng");
  assert.equal(q.from, "bob");
  assert.ok(q.has.has("file"));
  assert.equal(q.after, "2026-11-01T00:00:00.000Z");
  assert.equal(q.before, "2026-11-02T00:00:00.000Z");
});

test("polls: create, vote, move a single vote, multiple choice, anonymous, close", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    assert.throws(() => t.team.createPoll(t.alice, general.id, { question: "Lunch?", options: ["Pizza"] }), status(400));
    assert.throws(() => t.team.createPoll(t.alice, general.id, { question: "Lunch?", options: ["Pizza", "pizza"] }), status(400));
    const poll = t.team.createPoll(t.alice, general.id, { question: "Lunch?", options: ["Pizza", "Sushi", "Soup"] });
    assert.equal(poll.text, "Lunch?");
    assert.deepEqual(poll.poll!.options.map((o) => o.text), ["Pizza", "Sushi", "Soup"]);
    // The options are sealed, not stored as plain text.
    const raw = t.store.database.prepare("SELECT ciphertext FROM team_polls").get() as { ciphertext: string };
    assert.doesNotMatch(raw.ciphertext, /Sushi/);

    t.team.vote(t.bob, poll.id, 0);
    let view = t.team.vote(t.bob, poll.id, 1);
    assert.deepEqual(view.poll!.options.map((o) => o.count), [0, 1, 0], "a single-choice vote moves");
    assert.equal(view.poll!.options[1]!.mine, true);
    view = t.team.vote(t.cara, poll.id, 1);
    assert.deepEqual(view.poll!.options[1]!.voters, ["Bob", "Cara"]);
    assert.equal(view.poll!.voters, 2);
    view = t.team.vote(t.cara, poll.id, 1);
    assert.equal(view.poll!.options[1]!.count, 1, "voting again takes the vote back");
    assert.throws(() => t.team.vote(t.bob, poll.id, 7), status(400));
    assert.throws(() => t.team.closePoll(t.bob, poll.id), status(403));
    assert.equal(t.team.closePoll(t.alice, poll.id).poll!.closed, true);
    assert.throws(() => t.team.vote(t.cara, poll.id, 0), status(400));
    assert.ok(t.events.some((e) => e.event.type === "poll" && e.event.messageId === poll.id));

    const multi = t.team.send(t.alice, general.id, { text: '/poll "Which days?" "Mon" "Tue" "Wed" --multiple --anonymous' }).message!;
    t.team.vote(t.bob, multi.id, 0);
    view = t.team.vote(t.bob, multi.id, 2);
    assert.deepEqual(view.poll!.options.map((o) => o.count), [1, 0, 1]);
    assert.deepEqual(view.poll!.options[0]!.voters, [], "anonymous polls hide who voted");
    assert.equal(view.poll!.anonymous, true);
    assert.throws(() => t.team.send(t.alice, general.id, { text: "/poll just a question" }), status(400));
    t.team.remove(t.alice, multi.id);
    assert.throws(() => t.team.vote(t.bob, multi.id, 0), status(404));
  } finally {
    t.close();
  }
});

test("incoming webhooks post as an app, check the token, and stop when the owner leaves", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const ops = t.team.createChannel(t.alice, ws.id, { name: "ops", members: ["bob"] });
    assert.throws(() => t.team.createWebhook(t.cara, ops.id, { name: "CI" }), status(404));
    const hook = t.team.createWebhook(t.bob, ops.id, { name: "Deploys" });
    const [, , , , id, token] = hook.path.split("/");
    assert.match(hook.path, /^\/api\/team\/hooks\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{43}$/);
    const stored = t.store.database.prepare("SELECT token_hash FROM team_webhooks").get() as { token_hash: string };
    assert.notEqual(stored.token_hash, token, "only a hash of the token is stored");

    const posted = t.team.postWebhook(id!, token!, { text: "Deployed v2 to production" });
    const msg = t.team.getMessage(t.alice, posted.messageId);
    assert.deepEqual(msg.app, { id, name: "Deploys" });
    assert.equal(msg.sender.username, "bob");
    assert.equal(msg.text, "Deployed v2 to production");
    const reply = t.team.postWebhook(id!, token!, { text: "Rolled back", threadId: posted.messageId });
    assert.equal(t.team.getMessage(t.alice, reply.messageId).parentId, posted.messageId);

    // A different last character (one in sixteen tokens already ends in "A", so don't just set it to "A").
    const wrong = `${token!.slice(0, -1)}${token!.endsWith("A") ? "B" : "A"}`;
    assert.notEqual(wrong, token);
    assert.throws(() => t.team.postWebhook(id!, wrong, { text: "x" }), status(404));
    assert.throws(() => t.team.postWebhook(id!, token!, { text: "  " }), status(400));
    assert.equal(t.team.webhooks(t.alice, ws.id).length, 1, "admins see every webhook");
    assert.equal(t.team.webhooks(t.bob, ws.id)[0]!.lastUsedAt !== null, true);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    assert.equal(t.team.webhooks(t.cara, ws.id).length, 0);
    assert.throws(() => t.team.deleteWebhook(t.cara, id!), status(403));

    t.team.leaveChannel(t.bob, ops.id);
    assert.throws(() => t.team.postWebhook(id!, token!, { text: "still here?" }), status(410));
    t.team.deleteWebhook(t.alice, id!);
    assert.throws(() => t.team.postWebhook(id!, token!, { text: "gone" }), status(404));
  } finally {
    t.close();
  }
});

test("huddles: join, signal only to the right person, mute, one huddle at a time, end", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const bar = t.team.sidebar(t.alice, ws.id);
    const general = bar.channels.find((c) => c.name === "general")!;
    const random = bar.channels.find((c) => c.name === "random")!;
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true, members: ["bob"] });

    assert.equal(t.team.huddle(t.alice, general.id), null);
    const started = t.team.joinHuddle(t.alice, general.id);
    assert.deepEqual(started.people.map((p) => p.username), ["alice"]);
    assert.deepEqual(started.iceServers, []);
    assert.match(t.team.list(t.bob, general.id).messages.at(-1)!.text, /started a huddle/);
    assert.equal(t.team.sidebar(t.bob, ws.id).channels.find((c) => c.id === general.id)!.huddle!.people, 1);
    assert.throws(() => t.team.joinHuddle(t.cara, secret.id), status(404), "only people who can see the channel can join");

    const joined = t.team.joinHuddle(t.bob, general.id);
    assert.deepEqual(joined.people.map((p) => p.username), ["alice", "bob"]);
    assert.ok(t.events.some((e) => e.event.type === "huddle" && e.event.action === "joined" && e.event.sub === t.bob.sub));

    t.events.length = 0;
    t.team.signalHuddle(t.bob, general.id, { to: t.alice.sub, data: { description: { type: "offer", sdp: "v=0 fake" } } });
    const signal = t.events.find((e) => e.event.type === "huddle-signal")!;
    assert.deepEqual(signal.subs, [t.alice.sub], "a signal goes only to the person it is for");
    assert.equal(signal.event.from, t.bob.sub);
    t.team.signalHuddle(t.alice, general.id, { to: t.bob.sub, data: { candidate: { candidate: "candidate:1 1 udp 1 192.0.2.1 5000 typ host", sdpMid: "0" } } });
    assert.throws(() => t.team.signalHuddle(t.cara, general.id, { to: t.alice.sub, data: { candidate: null } }), status(404), "outsiders cannot signal");
    assert.throws(() => t.team.signalHuddle(t.bob, general.id, { to: t.cara.sub, data: { candidate: null } }), status(404));
    assert.throws(() => t.team.signalHuddle(t.bob, general.id, { to: t.alice.sub, data: { description: { type: "rollback", sdp: "" } } }), status(400));

    assert.equal(t.team.updateHuddle(t.bob, general.id, { muted: true, video: true }).people.find((p) => p.username === "bob")!.muted, true);
    assert.throws(() => t.team.updateHuddle(t.cara, general.id, { muted: true }), status(404));

    // Joining another huddle leaves the first one.
    t.team.joinHuddle(t.bob, random.id);
    assert.deepEqual(t.team.huddle(t.alice, general.id)!.people.map((p) => p.username), ["alice"]);
    t.advance(12 * 60_000);
    t.team.leaveHuddle(t.alice, general.id);
    assert.equal(t.team.huddle(t.alice, general.id), null);
    assert.match(t.team.list(t.alice, general.id).messages.at(-1)!.text, /ended the huddle after 12 minutes/);
    assert.equal(t.team.sidebar(t.alice, ws.id).channels.find((c) => c.id === general.id)!.huddle, null);
    t.team.leaveHuddle(t.bob, random.id);
  } finally {
    t.close();
  }
});

test("FABRIC_ICE_SERVERS parsing", () => {
  assert.deepEqual(parseIceServers(undefined), []);
  assert.deepEqual(parseIceServers(" "), []);
  assert.deepEqual(parseIceServers('[{"urls":"stun:stun.example.org:3478"},{"urls":["turn:turn.example.org:3478?transport=tcp"],"username":"u","credential":"p"}]'), [
    { urls: "stun:stun.example.org:3478" },
    { urls: ["turn:turn.example.org:3478?transport=tcp"], username: "u", credential: "p" },
  ]);
  assert.throws(() => parseIceServers("{}"), /JSON list/);
  assert.throws(() => parseIceServers('[{"urls":"https://example.org"}]'), /stun:/);
});

test("sharing a message: live link, access-checked, never across workspaces", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true, members: ["bob"] });
    const original = t.team.send(t.alice, secret.id, { text: "launch is Friday" }).message!;

    // Cara can't see the private channel, so she can't share from it.
    assert.throws(() => t.team.share(t.cara, original.id, { channelId: general.id }), status(404));
    const shared = t.team.share(t.bob, original.id, { channelId: general.id, text: "FYI" });
    assert.equal(shared.channelId, general.id);
    assert.equal(shared.message!.text, "FYI");
    const forBob = t.team.getMessage(t.bob, shared.message!.id).shared;
    assert.ok(forBob && forBob.available);
    assert.equal(forBob.text, "launch is Friday");
    assert.equal(forBob.channelName, "secret");
    assert.equal(forBob.sender.username, "alice");
    // Cara sees the comment, not the private message.
    assert.deepEqual(t.team.getMessage(t.cara, shared.message!.id).shared, { available: false });

    // Edits show through; sharing a share shares the original.
    t.team.edit(t.alice, original.id, "launch is Monday");
    const again = t.team.share(t.alice, shared.message!.id, { channelId: general.id });
    const inner = t.team.getMessage(t.alice, again.message!.id).shared;
    assert.ok(inner && inner.available);
    assert.equal(inner.id, original.id);
    assert.equal(inner.text, "launch is Monday");

    // Deleting the original removes it from every share.
    t.team.remove(t.alice, original.id);
    assert.equal(t.team.getMessage(t.bob, shared.message!.id).shared, null);
    assert.throws(() => t.team.share(t.bob, original.id, { channelId: general.id }), status(400));

    // You must be able to post where you share, and it stays in the workspace.
    const other = t.team.createWorkspace(t.bob, "Other");
    const otherGeneral = t.team.sidebar(t.bob, other.id).channels.find((c) => c.name === "general")!;
    const hello = t.team.send(t.bob, general.id, { text: "hello" }).message!;
    assert.throws(() => t.team.share(t.bob, hello.id, { channelId: otherGeneral.id }), status(400));
    assert.throws(() => t.team.share(t.cara, hello.id, { channelId: secret.id }), status(404));
  } finally {
    t.close();
  }
});

test("nextRun: daily, weekday and weekly times in the creator's time zone", () => {
  // Friday 2026-11-13 10:00 UTC = 13:00 in Moscow (UTC+3).
  const from = new Date("2026-11-13T10:00:00.000Z");
  assert.equal(nextRun("day", 9 * 60, null, 180, from), "2026-11-14T06:00:00.000Z", "09:00 Moscow tomorrow");
  assert.equal(nextRun("day", 14 * 60, null, 180, from), "2026-11-13T11:00:00.000Z", "14:00 Moscow later today");
  assert.equal(nextRun("weekday", 9 * 60, null, 180, from), "2026-11-16T06:00:00.000Z", "skips the weekend");
  assert.equal(nextRun("week", 10 * 60, 3, 0, from), "2026-11-18T10:00:00.000Z", "next Wednesday");
  assert.equal(nextRun("day", 30, null, -300, new Date("2026-11-14T05:00:00.000Z")), "2026-11-14T05:30:00.000Z", "00:30 in New York");
});

test("workflows: welcome new members, post on a schedule, pause and permissions", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const welcome = t.team.createWorkflow(t.alice, general.id, { kind: "welcome", name: "Hello", text: "Welcome, {name}! Read the pins first." });
    assert.equal(welcome.kind, "welcome");
    const raw = t.store.database.prepare("SELECT ciphertext FROM team_workflows").get() as { ciphertext: string };
    assert.doesNotMatch(raw.ciphertext, /pins/, "workflow text is sealed");

    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const self = t.team.openConversation(t.bob, ws.id, []);
    const got = t.team.list(t.bob, self.id).messages.at(-1)!;
    assert.equal(got.text, "Welcome, Bob! Read the pins first.");
    assert.equal(got.app!.name, "Hello · #general");
    assert.ok(t.team.activity(t.bob, ws.id).some((a) => a.message.id === got.id), "the welcome shows in Activity");

    assert.throws(() => t.team.createWorkflow(t.bob, general.id, { kind: "recurring", text: "x", every: "day", at: "25:00" }), status(400));
    assert.throws(() => t.team.createWorkflow(t.bob, general.id, { kind: "recurring", text: "x", every: "week", at: "09:00" }), status(400));
    const standup = t.team.createWorkflow(t.bob, general.id, { kind: "recurring", name: "Standup", text: "What are you working on today?", every: "day", at: "10:30", tzOffset: 0 });
    assert.equal(standup.nextRunAt, "2026-11-12T10:30:00.000Z");
    assert.equal(standup.at, "10:30");

    t.advance(31 * 60_000);
    assert.equal(t.team.tick().sent, 1);
    const posted = t.team.list(t.alice, general.id).messages.at(-1)!;
    assert.equal(posted.text, "What are you working on today?");
    assert.deepEqual(posted.app, { id: standup.id, name: "Standup" });
    assert.equal(posted.sender.username, "bob");
    assert.equal(t.team.tick().sent, 0, "runs once per day");
    assert.equal(t.team.workflows(t.alice, general.id).find((w) => w.id === standup.id)!.nextRunAt, "2026-11-13T10:30:00.000Z");

    t.team.joinWorkspace(t.cara, ws.inviteCode);
    assert.throws(() => t.team.updateWorkflow(t.cara, standup.id, { paused: true }), status(403));
    assert.equal(t.team.updateWorkflow(t.alice, standup.id, { paused: true }).paused, true, "admins can pause anyone's workflow");
    t.advance(24 * 3600_000);
    assert.equal(t.team.tick().sent, 0, "paused workflows do not run");
    assert.equal(t.team.updateWorkflow(t.bob, standup.id, { paused: false }).nextRunAt, "2026-11-14T10:30:00.000Z");
    t.team.deleteWorkflow(t.bob, standup.id);
    assert.equal(t.team.workflows(t.alice, general.id).length, 1);
  } finally {
    t.close();
  }
});

test("workspace export: admins get public channels, owners can add private ones, never direct messages", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const root = t.team.send(t.bob, general.id, { text: "Ship it on Friday" }).message!;
    t.team.send(t.alice, general.id, { text: "Agreed", parentId: root.id });
    t.team.react(t.cara, root.id, "🚀");
    t.team.pin(t.alice, root.id, true);
    t.team.createPoll(t.alice, general.id, { question: "Lunch?", options: ["Pizza", "Soup"] });
    const gone = t.team.send(t.bob, general.id, { text: "oops" }).message!;
    t.team.remove(t.bob, gone.id);
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true, members: ["bob"] });
    t.team.send(t.alice, secret.id, { text: "private plans" });
    const dm = t.team.openConversation(t.alice, ws.id, ["bob"]);
    t.team.send(t.alice, dm.id, { text: "just between us" });

    assert.throws(() => t.team.exportWorkspace(t.bob, ws.id), status(403));
    t.team.setRole(t.alice, ws.id, "bob", "admin");
    assert.throws(() => t.team.exportWorkspace(t.bob, ws.id, { includePrivate: true }), status(403));

    const pub = t.team.exportWorkspace(t.bob, ws.id);
    assert.equal(pub.format, "fabric-teams-export/1");
    assert.deepEqual(pub.channels.map((c) => c.name).sort(), ["general", "random"]);
    const g = pub.channels.find((c) => c.name === "general")!;
    const exported = g.messages.find((m) => m.id === root.id)!;
    assert.equal(exported.text, "Ship it on Friday");
    assert.equal(exported.user, "bob");
    assert.equal(exported.replyCount, 1);
    assert.equal(exported.pinned, true);
    assert.deepEqual(exported.reactions, [{ emoji: "🚀", users: ["cara"] }]);
    assert.equal(g.messages.find((m) => m.threadParent === root.id)!.text, "Agreed");
    assert.deepEqual(g.messages.find((m) => m.poll)!.poll!.options.map((o) => o.text), ["Pizza", "Soup"]);
    assert.ok(!g.messages.some((m) => m.id === gone.id), "deleted messages are left out");
    assert.deepEqual(pub.people.map((p) => p.username), ["alice", "bob", "cara"]);
    const all = JSON.stringify(pub);
    assert.doesNotMatch(all, /private plans|just between us/);
    assert.equal(pub.includes.directMessages, false);
    assert.match(t.team.list(t.alice, general.id).messages.at(-1)!.text, /exported the workspace's public channel history/);

    const full = t.team.exportWorkspace(t.alice, ws.id, { includePrivate: true });
    assert.deepEqual(full.channels.map((c) => c.name).sort(), ["general", "random", "secret"]);
    assert.doesNotMatch(JSON.stringify(full), /just between us/);
  } finally {
    t.close();
  }
});

test("custom emoji: add, list, react, serve, remove; only raster images", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(40)]);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    assert.equal(imageType(png), "image/png");
    assert.equal(imageType(Buffer.from("GIF89a......")), "image/gif");
    assert.equal(imageType(svg), null);

    const added = t.team.addEmoji(t.bob, ws.id, { name: ":Party-Parrot:", data: png.toString("base64") });
    assert.equal(added.name, "party-parrot");
    assert.throws(() => t.team.addEmoji(t.alice, ws.id, { name: "party-parrot", data: png.toString("base64") }), status(409));
    assert.throws(() => t.team.addEmoji(t.alice, ws.id, { name: "evil", data: svg.toString("base64") }), status(400));
    assert.throws(() => t.team.addEmoji(t.alice, ws.id, { name: "bad name", data: png.toString("base64") }), status(400));
    assert.throws(() => t.team.addEmoji(t.alice, ws.id, { name: "huge", data: Buffer.concat([png, Buffer.alloc(130_000)]).toString("base64") }), status(413));
    assert.throws(() => t.team.addEmoji(t.cara, ws.id, { name: "outsider", data: png.toString("base64") }), status(404));
    assert.ok(t.events.some((e) => e.event.type === "emoji" && e.event.name === "party-parrot"));

    assert.deepEqual(t.team.sidebar(t.alice, ws.id).emoji, ["party-parrot"]);
    assert.equal(t.team.emojis(t.alice, ws.id)[0]!.createdBy.username, "bob");
    const image = t.team.emojiImage(t.alice, ws.id, "party-parrot");
    assert.equal(image.mime, "image/png");
    assert.ok(image.data.equals(png));
    assert.throws(() => t.team.emojiImage(t.cara, ws.id, "party-parrot"), status(404));
    const stored = t.store.database.prepare("SELECT ciphertext FROM team_emoji").get() as { ciphertext: string };
    assert.ok(!stored.ciphertext.includes(png.toString("base64").slice(0, 20)), "emoji images are sealed at rest");

    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const msg = t.team.send(t.alice, general.id, { text: "ship it :party-parrot:" }).message!;
    assert.equal(t.team.react(t.bob, msg.id, ":party-parrot:")[0]!.emoji, ":party-parrot:");

    t.team.joinWorkspace(t.cara, ws.inviteCode);
    assert.throws(() => t.team.removeEmoji(t.cara, ws.id, "party-parrot"), status(403));
    t.team.removeEmoji(t.alice, ws.id, "party-parrot");
    assert.deepEqual(t.team.sidebar(t.alice, ws.id).emoji, []);
    assert.throws(() => t.team.emojiImage(t.alice, ws.id, "party-parrot"), status(404));
  } finally {
    t.close();
  }
});

test("sidebar sections are personal: create, move channels, reorder, collapse, delete", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const dm = t.team.openConversation(t.alice, ws.id, ["bob"]);
    const projects = t.team.createSection(t.alice, ws.id, { name: "Projects" });
    const people = t.team.createSection(t.alice, ws.id, { name: "People" });
    assert.deepEqual(t.team.sections(t.alice, ws.id).map((s) => s.name), ["Projects", "People"]);
    assert.deepEqual(t.team.sections(t.bob, ws.id), [], "sections are personal");

    t.team.setChannelPrefs(t.alice, general.id, { sectionId: projects.id });
    t.team.setChannelPrefs(t.alice, dm.id, { sectionId: people.id });
    let bar = t.team.sidebar(t.alice, ws.id);
    assert.equal(bar.channels.find((c) => c.id === general.id)!.sectionId, projects.id);
    assert.equal(bar.direct.find((c) => c.id === dm.id)!.sectionId, people.id);
    assert.equal(t.team.sidebar(t.bob, ws.id).channels.find((c) => c.id === general.id)!.sectionId, null);
    // Bob can't use Alice's section.
    assert.throws(() => t.team.setChannelPrefs(t.bob, general.id, { sectionId: projects.id }), status(404));
    assert.throws(() => t.team.updateSection(t.bob, projects.id, { name: "Mine" }), status(404));

    const moved = t.team.updateSection(t.alice, people.id, { position: 0, name: "Teammates", collapsed: true });
    assert.deepEqual(moved.map((s) => [s.name, s.collapsed]), [["Teammates", true], ["Projects", false]]);
    assert.throws(() => t.team.createSection(t.alice, ws.id, { name: "" }), status(400));

    t.team.deleteSection(t.alice, projects.id);
    bar = t.team.sidebar(t.alice, ws.id);
    assert.equal(bar.channels.find((c) => c.id === general.id)!.sectionId, null, "channels go back to their default place");
    assert.deepEqual(bar.sections.map((s) => s.name), ["Teammates"]);
    t.team.setChannelPrefs(t.alice, dm.id, { sectionId: null });
    assert.equal(t.team.sidebar(t.alice, ws.id).direct[0]!.sectionId, null);
    assert.ok(t.events.some((e) => e.event.type === "sections" && e.subs.length === 1 && e.subs[0] === t.alice.sub));
  } finally {
    t.close();
  }
});

test("task lists: add, assign, due dates, tick off, reorder, my tasks, access", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true, members: ["bob"] });

    const a = t.team.createTask(t.alice, secret.id, { title: "Draft launch post", assignee: "bob", due: "2026-12-01", notes: "Keep it short" });
    const b = t.team.createTask(t.bob, secret.id, { title: "Book the venue" });
    assert.equal(a.assignee!.username, "bob");
    assert.equal(a.due, "2026-12-01");
    assert.equal(a.notes, "Keep it short");
    const stored = t.store.database.prepare("SELECT ciphertext FROM team_tasks WHERE id = ?").get(a.id) as { ciphertext: string };
    assert.ok(!stored.ciphertext.includes("launch"), "task titles are sealed at rest");

    // Cara can't see the private channel's list, be assigned in it, or change it.
    assert.throws(() => t.team.tasks(t.cara, secret.id), status(404));
    assert.throws(() => t.team.createTask(t.alice, secret.id, { title: "x", assignee: "cara" }), status(400));
    assert.throws(() => t.team.updateTask(t.cara, a.id, { done: true }), status(404));
    assert.throws(() => t.team.createTask(t.alice, secret.id, { title: "x", due: "2026-02-30" }), status(400));
    assert.throws(() => t.team.createTask(t.alice, secret.id, { title: " " }), status(400));
    // In a public channel, anyone in the workspace can be assigned.
    const c = t.team.createTask(t.alice, general.id, { title: "Say hi", assignee: "@cara" });
    assert.equal(c.assignee!.username, "cara");

    assert.deepEqual(t.team.myTasks(t.bob, ws.id).map((x) => x.title), ["Draft launch post"]);
    assert.equal(t.team.sidebar(t.bob, ws.id).tasks, 1);
    assert.equal(t.team.sidebar(t.cara, ws.id).tasks, 1);

    // Reorder, then tick off: done tasks move to the end.
    t.team.updateTask(t.bob, b.id, { position: 0 });
    assert.deepEqual(t.team.tasks(t.alice, secret.id).map((x) => x.title), ["Book the venue", "Draft launch post"]);
    const done = t.team.updateTask(t.bob, b.id, { done: true });
    assert.equal(done.done, true);
    assert.equal(done.doneBy!.username, "bob");
    assert.deepEqual(t.team.tasks(t.alice, secret.id).map((x) => [x.title, x.done]), [["Draft launch post", false], ["Book the venue", true]]);
    assert.equal(t.team.getChannel(t.alice, secret.id).openTasks, 1);
    assert.equal(t.team.updateTask(t.alice, b.id, { done: false }).doneAt, null);

    // Edit and reassign; the new assignee gets the event even outside the channel's members.
    const edited = t.team.updateTask(t.alice, c.id, { title: "Say hello", assignee: "bob", due: null });
    assert.equal(edited.title, "Say hello");
    assert.equal(edited.due, null);
    assert.ok(t.events.some((e) => e.event.type === "task" && e.event.taskId === c.id && e.event.action === "assigned"));
    assert.equal(t.team.myTasks(t.cara, ws.id).length, 0);

    // Leaving a private channel hides its tasks from "my tasks".
    t.team.leaveChannel(t.bob, secret.id);
    assert.deepEqual(t.team.myTasks(t.bob, ws.id).map((x) => x.title), ["Say hello"]);

    t.team.deleteTask(t.alice, a.id);
    assert.deepEqual(t.team.tasks(t.alice, secret.id).map((x) => x.title), ["Book the venue"]);
    assert.equal(dueDate("2028-02-29"), "2028-02-29");
  } finally {
    t.close();
  }
});

test("notification settings: per-channel level and private keywords", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    assert.equal(general.notify, null);
    assert.equal(t.team.setChannelPrefs(t.alice, general.id, { notify: "all" }).notify, "all");
    assert.equal(t.team.sidebar(t.bob, ws.id).channels.find((c) => c.id === general.id)!.notify, null, "settings are personal");
    assert.equal(t.team.setChannelPrefs(t.alice, general.id, { notify: "default" }).notify, null);
    assert.throws(() => t.team.setChannelPrefs(t.alice, general.id, { notify: "loud" }), status(400));

    assert.deepEqual(t.team.setKeywords(t.alice, ws.id, "Launch, invoice\nlaunch,  "), ["launch", "invoice"]);
    assert.deepEqual(t.team.sidebar(t.alice, ws.id).keywords, ["launch", "invoice"]);
    assert.deepEqual(t.team.keywords(t.bob, ws.id), []);
    const row = t.store.database.prepare("SELECT sealed_keywords FROM team_members WHERE sub = ?").get(t.alice.sub) as { sealed_keywords: string };
    assert.ok(!row.sealed_keywords.includes("invoice"), "keywords are sealed at rest");
    assert.ok(t.events.some((e) => e.event.type === "keywords" && e.subs.length === 1 && e.subs[0] === t.alice.sub));
    assert.throws(() => t.team.setKeywords(t.alice, ws.id, Array.from({ length: 26 }, (_, i) => `w${i}`)), status(400));
    assert.throws(() => t.team.setKeywords(t.alice, ws.id, ["x".repeat(41)]), status(400));
    assert.throws(() => t.team.setKeywords(t.cara, ws.id, ["hi"]), status(404));
    assert.deepEqual(t.team.setKeywords(t.alice, ws.id, []), []);
    assert.deepEqual(t.team.keywords(t.alice, ws.id), []);
  } finally {
    t.close();
  }
});

test("announcement channels: only admins and the creator post; thread replies optional", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const news = t.team.createChannel(t.bob, ws.id, { name: "news", members: ["cara", "alice"] });
    assert.equal(news.posting, "everyone");
    assert.equal(news.canPost, true);
    // Only the creator or an admin can change it.
    assert.throws(() => t.team.updateChannel(t.cara, news.id, { posting: "admins" }), status(403));
    assert.throws(() => t.team.updateChannel(t.bob, news.id, { posting: "owners" }), status(400));
    const limited = t.team.updateChannel(t.bob, news.id, { posting: "admins" });
    assert.equal(limited.posting, "admins");
    assert.equal(limited.threadReplies, true);

    const post = t.team.send(t.bob, news.id, { text: "Release notes are out" }).message!;
    t.team.send(t.alice, news.id, { text: "Admins can post too" });
    assert.throws(() => t.team.send(t.cara, news.id, { text: "me too" }), status(403));
    assert.throws(() => t.team.createPoll(t.cara, news.id, { question: "Q?", options: ["a", "b"] }), status(403));
    assert.throws(() => t.team.schedule(t.cara, news.id, { text: "later", sendAt: new Date(Date.parse("2026-11-12T11:00:00Z")).toISOString() }), status(403));
    // Replies in threads are still allowed, but not "also send to channel".
    t.team.send(t.cara, news.id, { text: "Thanks!", parentId: post.id });
    assert.throws(() => t.team.send(t.cara, news.id, { text: "Thanks!", parentId: post.id, alsoInChannel: true }), status(403));
    const forCara = t.team.getChannel(t.cara, news.id);
    assert.deepEqual([forCara.canPost, forCara.canReply], [false, true]);

    t.team.updateChannel(t.alice, news.id, { threadReplies: false });
    assert.throws(() => t.team.send(t.cara, news.id, { text: "again", parentId: post.id }), status(403));
    assert.equal(t.team.getChannel(t.cara, news.id).canReply, false);
    // Sharing into it counts as posting.
    const general = t.team.sidebar(t.cara, ws.id).channels.find((c) => c.name === "general")!;
    t.team.send(t.cara, general.id, { text: "hello" });

    t.team.updateChannel(t.bob, news.id, { posting: "everyone" });
    t.team.send(t.cara, news.id, { text: "open again" });
    const notes = t.team.list(t.alice, news.id).messages.filter((m) => m.kind === "system").map((m) => m.text);
    assert.ok(notes.some((n) => n.startsWith("limited posting")));
    assert.ok(notes.includes("let everyone post in this channel"));
    assert.throws(() => t.team.updateChannel(t.alice, t.team.openConversation(t.alice, ws.id, ["bob"]).id, { posting: "admins" }), status(400));
  } finally {
    t.close();
  }
});

test("drafts: saved per person and channel, sealed, cleared by sending", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true });

    const saved = t.team.saveDraft(t.alice, general.id, { text: "half a thought about the launch" })!;
    assert.equal(saved.text, "half a thought about the launch");
    t.team.saveDraft(t.alice, secret.id, { text: "private draft" });
    assert.deepEqual(t.team.drafts(t.alice, ws.id).map((d) => d.text).sort(), ["half a thought about the launch", "private draft"]);
    assert.equal(t.team.sidebar(t.alice, ws.id).drafts, 2);
    assert.deepEqual(t.team.drafts(t.bob, ws.id), [], "drafts are personal");
    const raw = t.store.database.prepare("SELECT ciphertext FROM team_drafts").all() as { ciphertext: string }[];
    assert.ok(raw.every((r) => !r.ciphertext.includes("launch")), "drafts are sealed at rest");
    assert.ok(t.events.some((e) => e.event.type === "drafts" && e.subs.length === 1 && e.subs[0] === t.alice.sub));

    // Saving again replaces it; a thread reply leaves it; sending in the channel uses it up.
    t.team.saveDraft(t.alice, general.id, { text: "the launch is Friday" });
    assert.equal(t.team.drafts(t.alice, ws.id).find((d) => d.channel.id === general.id)!.text, "the launch is Friday");
    const parent = t.team.send(t.bob, general.id, { text: "question?" }).message!;
    t.team.send(t.alice, general.id, { text: "a reply", parentId: parent.id });
    assert.equal(t.team.sidebar(t.alice, ws.id).drafts, 2);
    t.team.send(t.alice, general.id, { text: "the launch is Friday" });
    assert.deepEqual(t.team.drafts(t.alice, ws.id).map((d) => d.channel.id), [secret.id]);

    // Empty text deletes; you can only draft where you are a member.
    assert.equal(t.team.saveDraft(t.alice, secret.id, { text: "   " }), null);
    assert.equal(t.team.sidebar(t.alice, ws.id).drafts, 0);
    assert.throws(() => t.team.saveDraft(t.bob, secret.id, { text: "hi" }), status(404));
    assert.throws(() => t.team.saveDraft(t.alice, general.id, { text: "x".repeat(4001) }), status(400));
    assert.throws(() => t.team.saveDraft(t.alice, general.id, { text: 5 }), status(400));

    // Leaving a channel hides its draft.
    const ideas = t.team.createChannel(t.alice, ws.id, { name: "ideas" });
    t.team.joinChannel(t.bob, ideas.id);
    t.team.saveDraft(t.bob, ideas.id, { text: "bob's draft" });
    assert.equal(t.team.drafts(t.bob, ws.id).length, 1);
    t.team.leaveChannel(t.bob, ideas.id);
    assert.deepEqual(t.team.drafts(t.bob, ws.id), []);
  } finally {
    t.close();
  }
});

test("converting a public channel to private: admins only, one way, hides it from non-members", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const plans = t.team.createChannel(t.bob, ws.id, { name: "plans" });
    t.team.joinChannel(t.alice, plans.id);
    t.team.send(t.bob, plans.id, { text: "acquisition target list" });
    assert.equal(t.team.search(t.cara, ws.id, "acquisition").messages.length, 1, "public: everyone can find it");

    // Only admins, even though Bob created it; and only members (Alice joined) can change it.
    assert.throws(() => t.team.updateChannel(t.bob, plans.id, { private: true }), status(403));
    assert.throws(() => t.team.updateChannel(t.alice, general.id, { private: true }), status(400));
    assert.throws(() => t.team.updateChannel(t.alice, plans.id, { private: "yes" }), status(400));
    const before = t.events.length;
    const made = t.team.updateChannel(t.alice, plans.id, { private: true });
    assert.equal(made.kind, "private");
    assert.ok(t.events.slice(before).some((e) => e.event.type === "channel" && e.subs.includes(t.cara.sub)), "non-members are told it has gone");
    assert.match(t.team.list(t.bob, plans.id).messages.at(-1)!.text, /made this channel private/);

    // Members keep it; everyone else loses it, its history and its search results.
    assert.ok(t.team.sidebar(t.bob, ws.id).channels.some((c) => c.id === plans.id));
    assert.throws(() => t.team.list(t.cara, plans.id), status(404));
    assert.throws(() => t.team.joinChannel(t.cara, plans.id), status(404));
    assert.equal(t.team.search(t.cara, ws.id, "acquisition").messages.length, 0);
    assert.ok(!t.team.browseChannels(t.cara, ws.id).some((c) => c.id === plans.id));

    // There is no way back, and making it private again changes nothing.
    assert.throws(() => t.team.updateChannel(t.alice, plans.id, { private: false }), status(400));
    assert.equal(t.team.updateChannel(t.alice, plans.id, { private: true }).kind, "private");
    assert.equal(t.team.list(t.bob, plans.id).messages.filter((m) => /made this channel private/.test(m.text)).length, 1);
  } finally {
    t.close();
  }
});

test("channel insights: counts only, by period, for the creator and admins", () => {
  const t = setup();
  try {
    const DAY = 86_400_000;
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const eng = t.team.createChannel(t.bob, ws.id, { name: "eng" });
    t.team.joinChannel(t.alice, eng.id);
    t.team.joinChannel(t.cara, eng.id);

    // 12 Nov: three messages, one a reply. 22 Nov: one, plus one deleted. 17 Dec: one.
    const a = t.team.send(t.bob, eng.id, { text: "a" }).message!;
    t.team.send(t.bob, eng.id, { text: "b" });
    t.team.send(t.cara, eng.id, { text: "re", parentId: a.id });
    t.advance(10 * DAY);
    t.team.send(t.bob, eng.id, { text: "c" });
    t.team.remove(t.cara, t.team.send(t.cara, eng.id, { text: "oops" }).message!.id);
    t.advance(25 * DAY);
    t.team.send(t.cara, eng.id, { text: "e" });

    const month = t.team.insights(t.bob, eng.id, 30);
    assert.equal(month.perDay.length, 30);
    assert.equal(month.perDay[0]!.date, "2026-11-18");
    assert.deepEqual(month.perDay.at(-1), { date: "2026-12-17", messages: 1 });
    assert.equal(month.messages, 2, "the deleted message and older ones don't count");
    assert.equal(month.activePeople, 2);
    assert.equal(month.joined, 0);
    assert.equal(month.members, 3);

    const quarter = t.team.insights(t.alice, eng.id, "90");
    assert.equal(quarter.messages, 5, "system messages don't count");
    assert.equal(quarter.replies, 1);
    assert.equal(quarter.fromApps, 0);
    assert.equal(quarter.joined, 3);
    assert.deepEqual(quarter.topPeople.map((p) => [p.person.username, p.messages]), [["bob", 3], ["cara", 2]]);
    assert.ok(!JSON.stringify(quarter).includes("oops"), "no message content");
    assert.equal(t.team.insights(t.bob, eng.id, 7).messages, 1);

    assert.throws(() => t.team.insights(t.cara, eng.id, 30), status(403), "members who aren't the creator or an admin");
    assert.throws(() => t.team.insights(t.bob, eng.id, 14), status(400));
    assert.throws(() => t.team.insights(t.dan, eng.id, 30), status(404));
    const dm = t.team.openConversation(t.alice, ws.id, ["bob"]);
    assert.throws(() => t.team.insights(t.alice, dm.id, 30), status(400));
  } finally {
    t.close();
  }
});

test("quietUntil: working hours in the person's time zone", () => {
  const week = { days: [1, 2, 3, 4, 5], from: 9 * 60, to: 18 * 60, timeZone: "Europe/Moscow" };
  // Thursday 2026-11-12 10:00 UTC = 13:00 in Moscow.
  assert.equal(quietUntil(week, new Date("2026-11-12T10:00:00.000Z")), null, "inside working hours");
  assert.equal(quietUntil(week, new Date("2026-11-12T16:30:00.000Z")), "2026-11-13T06:00:00.000Z", "19:30 Thursday → 09:00 Friday");
  assert.equal(quietUntil(week, new Date("2026-11-13T15:00:00.000Z")), "2026-11-16T06:00:00.000Z", "18:00 Friday → 09:00 Monday");
  assert.equal(quietUntil(week, new Date("2026-11-13T05:59:30.000Z")), "2026-11-13T06:00:00.000Z", "just before the start");
  assert.equal(quietUntil({ ...week, timeZone: "America/New_York" }, new Date("2026-11-12T12:00:00.000Z")), "2026-11-12T14:00:00.000Z", "07:00 in New York");
  assert.equal(quietUntil({ ...week, days: [] }, new Date("2026-11-12T16:30:00.000Z")), null);
  assert.equal(quietUntil(null, new Date()), null);
});

test("notification schedule: quiet outside working hours, shown to others, validated", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const aliceFor = (who: typeof t.bob) => t.team.people(who, ws.id, "").find((p) => p.username === "alice")!;
    assert.equal(t.team.notifySchedule(t.alice, ws.id), null);

    // Now: Thursday 13:00 in Moscow.
    const set = t.team.setNotifySchedule(t.alice, ws.id, { days: [5, 1, 2, 3, 4, 4], from: "09:00", to: "18:00", timeZone: "Europe/Moscow" });
    assert.deepEqual(set, { days: [1, 2, 3, 4, 5], from: 540, to: 1080, timeZone: "Europe/Moscow" });
    assert.ok(t.events.some((e) => e.event.type === "members" && e.subs.includes(t.bob.sub)));
    assert.equal(aliceFor(t.bob).dnd, false);

    t.advance(6 * 3_600_000); // 19:00
    const quiet = aliceFor(t.bob);
    assert.equal(quiet.dnd, true, "others see it");
    assert.equal(quiet.quietHours, true);
    assert.equal(quiet.dndUntil, "2026-11-13T06:00:00.000Z");

    // A longer pause wins; a shorter one ends with the quiet hours.
    t.team.setPresence(t.alice, ws.id, { dndUntil: "2026-11-13T09:00:00.000Z" });
    assert.equal(aliceFor(t.bob).dndUntil, "2026-11-13T09:00:00.000Z");
    t.team.setPresence(t.alice, ws.id, { dndUntil: "2026-11-12T17:00:00.000Z" });
    assert.equal(aliceFor(t.bob).dndUntil, "2026-11-13T06:00:00.000Z");

    assert.throws(() => t.team.setNotifySchedule(t.alice, ws.id, { days: [1], from: "18:00", to: "09:00", timeZone: "Europe/Moscow" }), status(400));
    assert.throws(() => t.team.setNotifySchedule(t.alice, ws.id, { days: [7], from: "09:00", to: "18:00", timeZone: "Europe/Moscow" }), status(400));
    assert.throws(() => t.team.setNotifySchedule(t.alice, ws.id, { days: [1], from: "9am", to: "18:00", timeZone: "Europe/Moscow" }), status(400));
    assert.throws(() => t.team.setNotifySchedule(t.alice, ws.id, { days: [1], from: "09:00", to: "18:00", timeZone: "Mars/Olympus" }), status(400));
    assert.throws(() => t.team.setNotifySchedule(t.cara, ws.id, null), status(404));

    // Off again: back to notifications at any time.
    t.team.setPresence(t.alice, ws.id, { dndUntil: null });
    assert.equal(t.team.setNotifySchedule(t.alice, ws.id, null), null);
    assert.equal(aliceFor(t.bob).dnd, false);
  } finally {
    t.close();
  }
});

test("message retention: owners only, announced, erases only what is past the limit", () => {
  const t = setup();
  try {
    const DAY = 86_400_000;
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const dm = t.team.openConversation(t.alice, ws.id, ["bob"]);

    // Day 0.
    const old = t.team.send(t.bob, general.id, { text: "old news" }).message!;
    t.team.react(t.alice, old.id, "👍");
    t.team.pin(t.bob, old.id, true);
    t.team.save(t.bob, old.id, {});
    const oldThread = t.team.send(t.bob, general.id, { text: "old thread" }).message!;
    t.team.send(t.alice, general.id, { text: "old reply", parentId: oldThread.id });
    const liveThread = t.team.send(t.bob, general.id, { text: "live thread" }).message!;
    t.team.send(t.alice, dm.id, { text: "old dm" });
    // Day 25 and day 31.
    t.advance(25 * DAY);
    t.team.send(t.alice, general.id, { text: "fresh reply", parentId: liveThread.id });
    t.advance(6 * DAY);
    t.team.send(t.bob, general.id, { text: "new news" });

    t.team.tick();
    assert.equal(t.team.list(t.bob, general.id).messages.filter((m) => m.text === "old news").length, 1, "off by default: nothing is erased");
    assert.equal(t.team.sidebar(t.alice, ws.id).workspace.retentionDays, null);

    assert.throws(() => t.team.setRetention(t.bob, ws.id, 30), status(403));
    assert.throws(() => t.team.setRetention(t.alice, ws.id, 5), status(400));
    assert.throws(() => t.team.setRetention(t.alice, ws.id, 30.5), status(400));
    assert.throws(() => t.team.setRetention(t.alice, ws.id, "soon"), status(400));
    assert.equal(t.team.setRetention(t.alice, ws.id, 30).retentionDays, 30);
    assert.equal(t.team.sidebar(t.bob, ws.id).workspace.retentionDays, 30);
    assert.ok(t.events.some((e) => e.event.type === "workspace" && e.subs.includes(t.bob.sub)));

    t.team.tick(); // the sweep runs on the server tick
    const texts = t.team.list(t.bob, general.id).messages.filter((m) => !m.deleted).map((m) => m.text);
    assert.ok(texts.includes("new news"));
    assert.ok(texts.some((x) => /deleted after 30 days/.test(x)), "the change is announced in #general");
    for (const gone of ["old news", "old thread", "live thread"]) assert.ok(!texts.includes(gone), gone);
    assert.equal(t.team.thread(t.bob, liveThread.id).replies.map((r) => r.text).join(), "fresh reply", "newer replies stay");
    assert.deepEqual(t.team.list(t.bob, dm.id).messages.filter((m) => !m.deleted).map((m) => m.text), [], "conversations too");
    assert.deepEqual(t.team.saved(t.bob, ws.id), []);
    for (const table of ["team_pins", "team_reactions", "team_saved"]) {
      assert.equal((t.store.database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, table);
    }
    assert.equal(t.team.sweepRetention(), 0, "nothing left to erase");

    assert.equal(t.team.setRetention(t.alice, ws.id, null).retentionDays, null);
    assert.ok(t.team.list(t.bob, general.id).messages.some((m) => /turned off message retention/.test(m.text)));
    t.advance(400 * DAY);
    assert.equal(t.team.sweepRetention(), 0, "off again: kept however old");
    assert.ok(t.team.list(t.bob, general.id).messages.some((m) => m.text === "new news"));
  } finally {
    t.close();
  }
});

test("huddles: raise hand, the host can lower it, and quick reactions go only to people in the call", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    t.team.joinHuddle(t.alice, general.id);
    t.team.joinHuddle(t.bob, general.id);
    const hand = (v: { people: { sub: string; hand: boolean }[] }, sub: string) => v.people.find((p) => p.sub === sub)!.hand;

    assert.equal(hand(t.team.huddle(t.bob, general.id)!, t.bob.sub), false);
    assert.equal(hand(t.team.updateHuddle(t.bob, general.id, { hand: true }), t.bob.sub), true);
    assert.throws(() => t.team.updateHuddle(t.cara, general.id, { hand: true }), status(404), "not in the call");
    t.team.updateHuddle(t.alice, general.id, { hand: true });
    assert.throws(() => t.team.updateHuddle(t.bob, general.id, { lower: t.alice.sub }), status(403), "only the host lowers others' hands");
    assert.equal(hand(t.team.updateHuddle(t.alice, general.id, { lower: t.bob.sub }), t.bob.sub), false, "the host lowers Bob's");
    assert.equal(hand(t.team.updateHuddle(t.alice, general.id, { lower: t.alice.sub }), t.alice.sub), false);
    assert.throws(() => t.team.updateHuddle(t.alice, general.id, { lower: t.cara.sub }), status(404));

    const before = t.events.length;
    t.team.reactHuddle(t.bob, general.id, "👏");
    const sent = t.events.slice(before).filter((e) => e.event.type === "huddle-reaction");
    assert.equal(sent.length, 1);
    assert.deepEqual([...sent[0]!.subs].sort(), [t.alice.sub, t.bob.sub].sort(), "people in the call, not the whole channel");
    assert.equal((sent[0]!.event as { emoji?: string }).emoji, "👏");
    assert.throws(() => t.team.reactHuddle(t.bob, general.id, "🎉"), status(429), "too fast");
    t.advance(400);
    t.team.reactHuddle(t.bob, general.id, "🎉");
    assert.throws(() => t.team.reactHuddle(t.bob, general.id, "<b>"), status(400));
    assert.throws(() => t.team.reactHuddle(t.cara, general.id, "👍"), status(404));

    // Leaving and rejoining starts with your hand down.
    t.team.updateHuddle(t.bob, general.id, { hand: true });
    t.team.leaveHuddle(t.bob, general.id);
    assert.equal(hand(t.team.joinHuddle(t.bob, general.id), t.bob.sub), false);
  } finally {
    t.close();
  }
});

test("jump to a date: first message at or after the time, else the latest, and only for people who can read", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const ideas = t.team.createChannel(t.alice, ws.id, { name: "ideas" });
    // A new channel already has its "joined" note, so jumping to the start lands there.
    const start = t.team.messageAt(t.alice, ideas.id, "2026-11-01T00:00:00Z");
    assert.equal(start.exact, true);
    assert.equal(t.team.getMessage(t.alice, start.messageId!).kind, "system");

    const a = t.team.send(t.alice, ideas.id, { text: "Thursday" }).message!;
    t.advance(86_400_000);
    const b = t.team.send(t.alice, ideas.id, { text: "Friday" }).message!;
    t.team.send(t.alice, ideas.id, { text: "a reply", parentId: b.id });
    t.advance(86_400_000);
    const c = t.team.send(t.alice, ideas.id, { text: "Saturday" }).message!;

    assert.deepEqual(t.team.messageAt(t.alice, ideas.id, a.createdAt), { messageId: a.id, exact: true });
    assert.deepEqual(t.team.messageAt(t.alice, ideas.id, "2026-11-13T00:00:00Z"), { messageId: b.id, exact: true });
    assert.deepEqual(t.team.messageAt(t.alice, ideas.id, b.createdAt), { messageId: b.id, exact: true });
    // Thread replies aren't stops in the channel; the next top-level message is.
    assert.deepEqual(t.team.messageAt(t.alice, ideas.id, new Date(Date.parse(b.createdAt) + 1).toISOString()), { messageId: c.id, exact: true });
    // Past the end: the latest message.
    assert.deepEqual(t.team.messageAt(t.alice, ideas.id, "2030-01-01T00:00:00Z"), { messageId: c.id, exact: false });

    assert.throws(() => t.team.messageAt(t.alice, ideas.id, "not a date"), status(400));
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true });
    assert.throws(() => t.team.messageAt(t.bob, secret.id, "2026-11-12T00:00:00Z"), (e: { status?: number }) => e.status === 403 || e.status === 404);
  } finally {
    t.close();
  }
});

test("following threads: automatic, explicit follow and unfollow, and who is told about replies", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    for (const p of [t.bob, t.cara, t.dan]) t.team.joinWorkspace(p, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    const told = (from: number) => t.events.slice(from).filter((e) => e.event.type === "thread-reply").flatMap((e) => e.subs).sort();

    const parent = t.team.send(t.alice, general.id, { text: "plan for Q1?" }).message!;
    assert.equal(t.team.thread(t.alice, parent.id).following, true, "you follow what you start");
    assert.equal(t.team.thread(t.bob, parent.id).following, false);

    let mark = t.events.length;
    t.team.send(t.bob, general.id, { text: "draft attached", parentId: parent.id });
    assert.deepEqual(told(mark), [t.alice.sub], "the starter hears about a reply; the replier doesn't hear about their own");
    assert.equal(t.team.thread(t.bob, parent.id).following, true, "you follow what you reply to");

    // Cara follows by hand; a mention makes Dan a follower but he hears through the mention, not twice.
    t.team.setFollow(t.cara, parent.id, true);
    mark = t.events.length;
    t.team.send(t.alice, general.id, { text: "thanks @bob, and @dan please review", parentId: parent.id });
    assert.deepEqual(told(mark), [t.cara.sub], "Bob and Dan are mentioned, so only Cara gets a thread-reply event");
    assert.ok(t.team.threads(t.cara, ws.id).some((x) => x.parent.id === parent.id), "followed threads are in Threads");

    // Unfollowing wins, even for the person who started it.
    t.team.setFollow(t.alice, parent.id, false);
    assert.equal(t.team.thread(t.alice, parent.id).following, false);
    assert.ok(!t.team.threads(t.alice, ws.id).some((x) => x.parent.id === parent.id));
    mark = t.events.length;
    t.team.send(t.dan, general.id, { text: "looks good", parentId: parent.id });
    assert.deepEqual(told(mark), [t.bob.sub, t.cara.sub]);
    assert.ok(!t.team.activity(t.alice, ws.id).some((a) => a.kind === "reply" && a.message.text === "looks good"), "nor in Activity");
    assert.ok(t.team.activity(t.cara, ws.id).some((a) => a.kind === "reply" && a.message.text === "looks good"));

    // A reply's id works too; bad input and private channels are refused.
    assert.deepEqual(t.team.setFollow(t.alice, t.team.thread(t.alice, parent.id).replies[0]!.id, true), { following: true });
    assert.equal(t.team.thread(t.alice, parent.id).following, true);
    assert.throws(() => t.team.setFollow(t.alice, parent.id, "yes"), status(400));
    const secret = t.team.createChannel(t.alice, ws.id, { name: "secret", private: true });
    const hidden = t.team.send(t.alice, secret.id, { text: "x" }).message!;
    assert.throws(() => t.team.setFollow(t.bob, hidden.id, true), status(404));
  } finally {
    t.close();
  }
});

test("profile pronouns and time zone: set, cleared, validated, and the schedule's zone as a fallback", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    const bobSees = () => t.team.people(t.bob, ws.id).find((p) => p.username === "alice")!;
    assert.equal(bobSees().pronouns, null);
    assert.equal(bobSees().timeZone, null);

    const me = t.team.updateProfile(t.alice, ws.id, { pronouns: "  she/her ", timeZone: "Europe/Moscow" });
    assert.equal(me.pronouns, "she/her");
    assert.equal(me.timeZone, "Europe/Moscow");
    assert.equal(bobSees().pronouns, "she/her");
    assert.ok(t.events.some((e) => e.subs.includes(t.bob.sub) && e.event.type === "members"));

    assert.throws(() => t.team.updateProfile(t.alice, ws.id, { timeZone: "Mars/Olympus" }), status(400));
    assert.throws(() => t.team.updateProfile(t.alice, ws.id, { pronouns: "x".repeat(31) }), status(400));
    assert.equal(bobSees().timeZone, "Europe/Moscow");

    // Clearing the profile zone falls back to the zone in the notification schedule.
    t.team.setNotifySchedule(t.alice, ws.id, { days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00", timeZone: "Asia/Tokyo" });
    assert.equal(bobSees().timeZone, "Europe/Moscow");
    t.team.updateProfile(t.alice, ws.id, { timeZone: "", pronouns: null });
    assert.equal(bobSees().timeZone, "Asia/Tokyo");
    assert.equal(bobSees().pronouns, null);
  } finally {
    t.close();
  }
});

test("recent statuses: newest first, no duplicates, capped, private, and can be forgotten", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    assert.deepEqual(t.team.recentStatuses(t.alice, ws.id), []);

    t.team.setStatus(t.alice, ws.id, { emoji: "📅", text: "In a meeting" });
    t.team.setStatus(t.alice, ws.id, { emoji: "🚌", text: "Commuting" });
    t.team.setStatus(t.alice, ws.id, { emoji: "📅", text: "In a meeting" });
    // Clearing isn't remembered.
    t.team.setStatus(t.alice, ws.id, { emoji: null, text: null });
    assert.deepEqual(t.team.recentStatuses(t.alice, ws.id), [{ emoji: "📅", text: "In a meeting" }, { emoji: "🚌", text: "Commuting" }]);

    for (const n of [1, 2, 3, 4, 5, 6]) t.team.setStatus(t.alice, ws.id, { text: `Focus ${n}` });
    const recent = t.team.recentStatuses(t.alice, ws.id);
    assert.equal(recent.length, 5);
    assert.deepEqual(recent[0], { emoji: null, text: "Focus 6" });

    // Each person has their own list.
    assert.deepEqual(t.team.recentStatuses(t.bob, ws.id), []);
    t.team.forgetRecentStatuses(t.alice, ws.id);
    assert.deepEqual(t.team.recentStatuses(t.alice, ws.id), []);
  } finally {
    t.close();
  }
});

test("who can notify everyone: admins-only blocks @channel, @everyone and @here for members, in sends and edits", () => {
  const t = setup();
  try {
    const ws = t.team.createWorkspace(t.alice, "Acme");
    t.team.joinWorkspace(t.bob, ws.inviteCode);
    t.team.joinWorkspace(t.cara, ws.inviteCode);
    const general = t.team.sidebar(t.alice, ws.id).channels.find((c) => c.name === "general")!;
    assert.equal(t.team.getWorkspace(t.alice, ws.id).broadcast, "everyone");
    assert.ok(broadcasts("hey @channel!") && broadcasts("@here.") && broadcasts("cc @Everyone"));
    assert.ok(!broadcasts("mail me at bob@here.example") && !broadcasts("@herewego") && !broadcasts("@bob"));

    // By default anyone can.
    t.team.send(t.bob, general.id, { text: "@channel lunch is here" });

    assert.throws(() => t.team.setBroadcast(t.bob, ws.id, "admins"), status(403));
    assert.throws(() => t.team.setBroadcast(t.alice, ws.id, "nobody"), status(400));
    assert.equal(t.team.setBroadcast(t.alice, ws.id, "admins").broadcast, "admins");
    assert.equal(t.team.getWorkspace(t.bob, ws.id).broadcast, "admins");

    for (const text of ["@channel standup", "@everyone hi", "@here anyone?"]) {
      assert.throws(() => t.team.send(t.bob, general.id, { text }), status(403));
    }
    const plain = t.team.send(t.bob, general.id, { text: "@cara can you look?" }).message!;
    assert.throws(() => t.team.edit(t.bob, plain.id, "@here can you look?"), status(403));
    // Thread replies count too.
    assert.throws(() => t.team.send(t.bob, general.id, { text: "@channel see this", parentId: plain.id }), status(403));
    // Admins still can, and DMs aren't affected.
    t.team.setRole(t.alice, ws.id, "cara", "admin");
    const ok = t.team.send(t.cara, general.id, { text: "@channel release at noon" }).message!;
    assert.ok(ok.mentions.includes(t.bob.sub));
    const dm = t.team.openConversation(t.bob, ws.id, ["cara"]);
    t.team.send(t.bob, dm.id, { text: "@here ping" });

    t.team.setBroadcast(t.alice, ws.id, "everyone");
    t.team.send(t.bob, general.id, { text: "@here back to normal" });
  } finally {
    t.close();
  }
});
