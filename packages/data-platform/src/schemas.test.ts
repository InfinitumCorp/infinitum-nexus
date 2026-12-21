// © Infinitum Corporation®. All rights reserved.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EventContract } from "./schemas.ts";
import { CONTRACTS, EXCLUDED_PRODUCTS, FORBIDDEN_FIELDS, checkPayload, cidFields, contractFor } from "./schemas.ts";

const contract: EventContract = {
  description: "test",
  purposes: [],
  classification: "internal" as EventContract["classification"],
  retentionDays: 30,
  fields: {
    name: { type: "string", max: 5, required: true },
    who: { type: "cid" },
    count: { type: "integer", max: 10 },
    ratio: { type: "number", max: 1 },
    ok: { type: "boolean", equals: true },
    at: { type: "timestamp" },
    kind: { type: "media_type" },
    ref: { type: "id" },
  },
};

const msgs = (p: Record<string, unknown>) =>
  checkPayload(contract, p as never).map((x) => `${x.field}:${x.message}`);

test("valid payload has no problems", () => {
  assert.deepEqual(msgs({ name: "abc", who: "cid_1", count: 3, ratio: 0.5, ok: true, at: "2026-01-01T00:00:00Z", kind: "image/png", ref: "a:b" }), []);
});

test("required fields, unknown fields and forbidden fields are rejected", () => {
  assert.deepEqual(msgs({}), ["payload.name:required"]);
  assert.deepEqual(msgs({ name: null }), ["payload.name:required"]);
  assert.deepEqual(msgs({ name: "a", extra: 1 }), ["payload.extra:not in this event's contract"]);
  assert.deepEqual(msgs({ name: "a", Email: "x" }), ["payload.Email:this field is never collected"]);
});

test("type, bound and equals checks", () => {
  assert.deepEqual(msgs({ name: "toolong" }), ["payload.name:longer than 5"]);
  assert.deepEqual(msgs({ name: 1 }), ["payload.name:must be a string"]);
  assert.deepEqual(msgs({ name: "a", count: 1.5 }), ["payload.count:must be a non-negative integer"]);
  assert.deepEqual(msgs({ name: "a", count: -1 }), ["payload.count:must be a non-negative integer"]);
  assert.deepEqual(msgs({ name: "a", count: 11 }), ["payload.count:greater than 10"]);
  assert.deepEqual(msgs({ name: "a", ratio: 2 }), ["payload.ratio:greater than 1"]);
  assert.deepEqual(msgs({ name: "a", ok: false }), ["payload.ok:must be true"]);
  assert.deepEqual(msgs({ name: "a", at: "nope" }), ["payload.at:must be a timestamp"]);
  assert.deepEqual(msgs({ name: "a", kind: "nope" }), ["payload.kind:must be a media type"]);
  assert.deepEqual(msgs({ name: "a", ref: "bad id" }), ["payload.ref:must be an id"]);
});

test("non-finite numbers are rejected", () => {
  for (const v of [NaN, Infinity]) {
    assert.deepEqual(msgs({ name: "a", ratio: v }), ["payload.ratio:must be a non-negative number"]);
  }
  assert.deepEqual(msgs({ name: "a", count: NaN }), ["payload.count:must be a non-negative integer"]);
});

test("cidFields and contractFor", () => {
  assert.deepEqual(cidFields(contract), ["who"]);
  assert.equal(contractFor("no-such-product", "x"), undefined);
});

test("registry never lists excluded products and no contract declares a forbidden field", () => {
  for (const p of EXCLUDED_PRODUCTS) assert.equal(CONTRACTS[p], undefined, p);
  for (const [product, pc] of Object.entries(CONTRACTS)) {
    for (const [evt, ec] of Object.entries(pc.events)) {
      for (const f of Object.keys(ec.fields)) {
        assert.equal(FORBIDDEN_FIELDS.has(f.toLowerCase()), false, `${product}/${evt}.${f}`);
      }
    }
  }
});
