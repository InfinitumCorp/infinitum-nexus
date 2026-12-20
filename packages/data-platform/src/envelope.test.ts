import { test } from "node:test";
import assert from "node:assert/strict";
import { classificationRank, EnvelopeError, isId, parseClientEvent } from "./envelope.ts";

const valid = () => ({
  event_id: "evt-1",
  schema_version: "1.0",
  product: "cumulus",
  event_type: "file.created",
  occurred_at: "2026-12-20T10:00:00.123Z",
  tenant_id: "t1",
  subject_cid: "cid:abc",
  object_id: "obj_1",
  purpose: "product_analytics",
  payload: { a: 1, b: "x", c: true, d: null },
});

function problemsOf(input: unknown): Record<string, string> {
  try {
    parseClientEvent(input);
  } catch (e) {
    assert.ok(e instanceof EnvelopeError);
    return Object.fromEntries(e.problems.map((p) => [p.field, p.message]));
  }
  assert.fail("expected EnvelopeError");
}

test("accepts a valid event and optional fields may be omitted", () => {
  assert.deepEqual(parseClientEvent(valid()), valid());
  const { subject_cid: _s, object_id: _o, ...rest } = valid();
  assert.doesNotThrow(() => parseClientEvent(rest));
});

test("rejects non-objects", () => {
  for (const bad of [null, [], "x", 1]) assert.ok("$" in problemsOf(bad));
});

test("rejects server-only and unknown fields", () => {
  const p = problemsOf({ ...valid(), classification: "public", subject_id: "s", extra: 1 });
  assert.match(p.classification, /gateway/);
  assert.match(p.subject_id, /gateway/);
  assert.equal(p.extra, "unknown field");
});

test("validates ids, version, event type, timestamp and purpose", () => {
  const p = problemsOf({
    ...valid(),
    event_id: "-bad",
    schema_version: "2.0",
    event_type: "nodot",
    occurred_at: "2026-12-20T10:00:00+03:00",
    purpose: "spying",
    tenant_id: "",
  });
  for (const f of ["event_id", "schema_version", "event_type", "occurred_at", "purpose", "tenant_id"]) assert.ok(f in p, f);
  assert.ok("occurred_at" in problemsOf({ ...valid(), occurred_at: "2026-13-45T10:00:00Z" }));
});

test("validates payload values", () => {
  const p = problemsOf({ ...valid(), payload: { n: { x: 1 }, inf: Infinity, nan: NaN, ok: 1 } });
  assert.ok("payload.n" in p && "payload.inf" in p && "payload.nan" in p);
  assert.ok(!("payload.ok" in p));
  assert.ok("payload" in problemsOf({ ...valid(), payload: [] }));
});

test("isId and classificationRank", () => {
  assert.ok(isId("a.b:c-d_e"));
  assert.ok(!isId("a b") && !isId("") && !isId(5) && !isId("x".repeat(129)));
  assert.ok(classificationRank("public") < classificationRank("restricted"));
});
