import test from "node:test";
import assert from "node:assert/strict";
import { parseClientEvent, EnvelopeError, SCHEMA_VERSION, PURPOSES, isId, classificationRank } from "./envelope.ts";

function valid(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: "evt_1",
    schema_version: SCHEMA_VERSION,
    product: "nexus",
    event_type: "file.opened",
    occurred_at: "2026-12-29T00:00:00Z",
    tenant_id: "tenant_1",
    purpose: PURPOSES[0],
    payload: { a: 1, b: "x", c: true, d: null },
    ...over,
  };
}

function problems(input: unknown): string[] {
  try {
    parseClientEvent(input);
  } catch (e) {
    assert.ok(e instanceof EnvelopeError);
    return e.problems.map((p) => p.field);
  }
  return [];
}

test("accepts a valid event and returns it", () => {
  const ev = valid();
  assert.equal(parseClientEvent(ev) as unknown, ev);
});

test("rejects non-objects", () => {
  for (const bad of [null, [], "x", 3]) assert.deepEqual(problems(bad), ["$"]);
});

test("rejects server-only and unknown fields", () => {
  const f = problems(valid({ zzz_unknown: 1 }));
  assert.ok(f.includes("zzz_unknown"));
});

test("rejects bad schema version, timestamp and purpose", () => {
  assert.ok(problems(valid({ schema_version: "0.1" })).includes("schema_version"));
  assert.ok(problems(valid({ occurred_at: "2026-12-29 00:00:00" })).includes("occurred_at"));
  assert.ok(problems(valid({ occurred_at: "2026-13-45T00:00:00Z" })).includes("occurred_at"));
  assert.ok(problems(valid({ purpose: "nope" })).includes("purpose"));
});

test("rejects non-scalar and non-finite payload values", () => {
  const f = problems(valid({ payload: { nested: {}, n: Infinity, ok: 1 } }));
  assert.ok(f.includes("payload.nested"));
  assert.ok(f.includes("payload.n"));
  assert.ok(!f.includes("payload.ok"));
  assert.ok(problems(valid({ payload: [] })).includes("payload"));
});

test("aggregates multiple problems and validates optional ids", () => {
  const f = problems(valid({ event_id: "", subject_cid: "bad id!", event_type: "nodot" }));
  assert.ok(f.includes("event_id") && f.includes("subject_cid") && f.includes("event_type"));
});

test("isId and classificationRank", () => {
  assert.equal(isId(5), false);
  assert.ok(classificationRank("restricted") > classificationRank("public"));
});
