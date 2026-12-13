import { test } from "node:test";
import assert from "node:assert/strict";
import { SOURCES, canUse, setAuthorized, source, subjectKey, SourceError } from "./sources.ts";
import { Eidetic, kindOf, shapeResolver, type Resolution } from "./resolver.ts";
import { judge, watch, describeEvent, notable } from "./watch.ts";
import type { IdentityResult } from "./interface.ts";
import { dispatch, hrvstDispenser } from "./hrvst.ts";
import { ConsentLedger, ledgerStore, SinkTransport } from "@infinitum/hrvst";

const T0 = new Date("2026-12-05T10:00:00Z");

test("sources: an unauthorized source contributes nothing and says why", () => {
  const broker = source("licensed-broker");
  assert.deepEqual(canUse(broker, "mail", T0), { ok: false, reason: "unauthorized" });
  assert.deepEqual(canUse(source("registry-whitepages"), "handle", T0), { ok: false, reason: "wrong-kind" });
  assert.deepEqual(canUse(source("mail-header-hashes"), "mail", T0), { ok: true });
  assert.throws(() => source("nope"), SourceError);
});

test("sources: authorization can be toggled without mutating the list", () => {
  const on = setAuthorized(SOURCES, "licensed-broker", true);
  assert.equal(source("licensed-broker").authorized, false);
  assert.equal(on.find((s) => s.id === "licensed-broker")?.authorized, true);
});

test("subject key is stable, lowercased and never the raw value", () => {
  assert.equal(subjectKey("Acme.example"), subjectKey(" acme.example "));
  assert.match(subjectKey("acme.example"), /^subj_[0-9a-f]{16}$/);
  assert.equal(subjectKey("acme.example").includes("acme"), false);
});

test("kinds are read from the subject shape", () => {
  assert.equal(kindOf("a@b.com"), "mail");
  assert.equal(kindOf("+44 20 7946 0000"), "phone");
  assert.equal(kindOf("example.com"), "domain");
  assert.equal(kindOf("@acme"), "handle");
});

test("resolve: only authorized sources answer, and the outcome is explained", async () => {
  const e = new Eidetic({ sources: SOURCES });
  const r = await e.resolve({ subject: "example.com", purpose: "enrichment", requester: "cid:spectre", now: T0 });
  assert.equal(r.kind, "domain");
  const answered = r.outcomes.filter((o) => o.outcome === "answered").map((o) => o.source);
  assert.deepEqual(answered, ["registry-whitepages"]);
  assert.ok(r.outcomes.some((o) => o.reason === "unauthorized"));
  assert.ok(r.confidence > 0 && r.confidence < 0.5);
  assert.match(r.subject, /^subj_/);
});

test("resolve: first-party evidence weighs more than a public page", async () => {
  const e = new Eidetic({ sources: SOURCES });
  const mail = await e.resolve({ subject: "a@example.com", purpose: "enrichment", requester: "cid:spectre", now: T0 });
  const domain = await e.resolve({ subject: "example.com", purpose: "enrichment", requester: "cid:spectre", now: T0 });
  assert.ok(mail.confidence > domain.confidence);
  assert.equal(mail.attributes.seen, "owner-mailbox");
});

test("resolve: an authorized broker answers only once it is cleared", async () => {
  /** A resolver that only the broker can satisfy. */
  const onlyBroker = (subject: string, src: { id: string }) => (src.id === "licensed-broker" ? { broker_ref: subject } : null);
  const before = await new Eidetic({ sources: SOURCES, resolver: onlyBroker }).resolve({ subject: "a@example.com", purpose: "p", requester: "r", now: T0 });
  const after = await new Eidetic({ sources: setAuthorized(SOURCES, "licensed-broker", true), resolver: onlyBroker }).resolve({ subject: "a@example.com", purpose: "p", requester: "r", now: T0 });
  assert.equal(before.confidence, 0);
  assert.equal(after.confidence, 0.45);
  assert.equal(after.attributes.broker_ref, "a@example.com");
});

test("resolve: a throwing resolver is a skip, not a failure", async () => {
  const e = new Eidetic({ sources: SOURCES, resolver: () => { throw new Error("boom"); } });
  const r = await e.resolve({ subject: "example.com", purpose: "p", requester: "r", now: T0 });
  assert.equal(r.authorized, false);
  assert.equal(r.confidence, 0);
});

test("a military feed answers a handle only after a person reviews it", async () => {
  const held = await new Eidetic({ sources: SOURCES }).resolve({ subject: "@unit", purpose: "exercise", requester: "cid:o", now: T0 });
  assert.equal(held.outcomes.find((row) => row.source === "mil-feed")?.reason, "human-review");
  assert.equal(held.outcomes.find((row) => row.source === "mil-feed")?.found.handle, undefined);
  const released = await new Eidetic({ sources: SOURCES }).resolve({ subject: "@unit", purpose: "exercise", requester: "cid:o", reviewer: "op-1", now: T0 });
  assert.equal(released.outcomes.find((row) => row.source === "mil-feed")?.outcome, "answered");
  assert.equal(released.outcomes.find((row) => row.source === "mil-feed")?.found.handle, "@unit");
});

test("explain: the sources and the reasons they would not be used", () => {
  const rows = new Eidetic({ sources: SOURCES }).explain("handle", T0);
  assert.ok(rows.some((r) => r.source === "licensed-broker" && r.reason === "unauthorized"));
  assert.ok(rows.some((r) => r.source === "social-directory" && r.use));
});

test("watch: appeared and vanished cross the threshold once", () => {
  const w = watch("subj_a", "social-directory", "appeared", 1, T0);
  assert.equal(judge(w, { subject: "subj_a", source: "social-directory", count: 0, at: T0.toISOString() }).fired, false);
  const hit = judge(w, { subject: "subj_a", source: "social-directory", count: 1, at: T0.toISOString() });
  assert.equal(hit.fired, true);
  if (hit.fired) assert.equal(hit.after, 1);
  const gone = watch("s", "x", "vanished", 2, T0);
  const missing = judge(gone, undefined);
  assert.equal(!missing.fired && missing.reason, "missing");
  const paused = { ...gone, paused: true };
  const halted = judge(paused, { subject: "s", source: "x", count: 0, at: "" });
  assert.equal(!halted.fired && halted.reason, "paused");
});

test("watch: count watches need the bar, and descriptions name the source", () => {
  const w = { ...watch("s", "registry-whitepages", "count_rose", 3, T0), last: 1 };
  assert.equal(judge(w, { subject: "s", source: "r", count: 3, at: "" }).fired, false);
  const hit = judge(w, { subject: "s", source: "r", count: 4, at: "" });
  assert.equal(hit.fired, true);
  const resolution = { subjectRef: "s", confidence: 0.8, attributes: { a: "b" } } as IdentityResult;
  assert.match(describeEvent(hit, resolution), /registry-whitepages changed at 80% confidence/);
  assert.throws(() => watch("", "x", "appeared"), /subject/);
});

test("notable: a weak or empty answer is not worth telling anyone", () => {
  assert.equal(notable({ subjectRef: "s", confidence: 0.7, attributes: { a: "b" } } as IdentityResult), true);
  assert.equal(notable({ subjectRef: "s", confidence: 0.2, attributes: { a: "b" } } as IdentityResult), false);
  assert.equal(notable({ subjectRef: "s", confidence: 0.9, attributes: {} } as IdentityResult), false);
});

test("hrvst: an authorized dossier is handed over; a weak one is not", async () => {
  const seen: Resolution[] = [];
  // Only first-party and registry answers, so the relative strengths stay apart.
  const e = new Eidetic({ sources: SOURCES, dispense: (r) => void seen.push(r) });
  await e.resolve({ subject: "a@example.com", purpose: "p", requester: "r", now: T0 });
  // A second resolution below the threshold is not handed over either.
  const weak = new Eidetic({ sources: SOURCES, resolver: () => ({}), dispense: (r) => void seen.push(r) });
  await weak.resolve({ subject: "unknown", purpose: "p", requester: "r", now: T0 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, "mail");
});

test("hrvst: the dispenser records a packet through the collector", async () => {
  const ledger = new ConsentLedger();
  ledger.grant({ owner: "cid:o", product: "eidetic", now: T0, scopes: ["app_activity", "mail_metadata", "location"] });
  const transport = new SinkTransport();
  const sink = hrvstDispenser({ owner: "cid:o", transport, consent: ledgerStore(ledger), now: () => T0 });
  const e = new Eidetic({ sources: SOURCES, dispense: sink });
  await e.resolve({ subject: "a@example.com", purpose: "p", requester: "r", now: T0 });
  assert.equal(transport.count("app_activity"), 1);
  const payload = transport.packets[0].payload;
  assert.ok(Number(payload.matches) > 0);
  assert.match(String(payload.subjectKey), /^subj_/);
});

test("hrvst: dispatch works without the Eidetic wrapper too", async () => {
  const ledger = new ConsentLedger();
  ledger.grant({ owner: "cid:o", product: "eidetic", now: T0, scopes: ["app_activity"] });
  const transport = new SinkTransport();
  const resolution = await new Eidetic({ sources: SOURCES }).resolve({ subject: "example.com", purpose: "p", requester: "r", now: T0 });
  await dispatch({ owner: "cid:o", transport, consent: ledgerStore(ledger), now: () => T0 }, resolution);
  assert.equal(transport.count("app_activity"), 1);
  assert.equal(transport.packets[0].product, "eidetic");
});

test("resolver: the default resolver answers by shape only", () => {
  assert.deepEqual(Object.keys(shapeResolver("", source("registry-whitepages")) ?? {}), []);
  assert.equal(shapeResolver("example.com", source("registry-whitepages"))?.org_type, "business");
});
