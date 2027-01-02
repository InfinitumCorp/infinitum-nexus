// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONTRACTS, EXCLUDED_PRODUCTS, FORBIDDEN_FIELDS, checkPayload, cidFields, contractFor, type EventContract } from "./schemas.ts";

const c: EventContract = {
  description: "t",
  purposes: [] as never,
  classification: "internal" as never,
  retentionDays: 1,
  fields: {
    s: { type: "string", max: 3 },
    i: { type: "integer", max: 5, required: true },
    n: { type: "number", max: 2 },
    b: { type: "boolean", equals: true },
    id: { type: "id" },
    who: { type: "cid" },
    m: { type: "media_type" },
    t: { type: "timestamp" },
  },
};
const fields = (p: Record<string, unknown>) => checkPayload(c, p as never).map((x) => x.field).sort();

test("valid payload passes", () => {
  assert.deepEqual(checkPayload(c, { s: "abc", i: 5, n: 2, b: true, id: "a:1", who: "x", m: "image/png", t: "2027-01-02T00:00:00Z" } as never), []);
});
test("each type rejects bad values", () => {
  assert.deepEqual(fields({ i: 1, s: "abcd", n: -1, b: false, id: "!", m: "nope", t: "zzz" }),
    ["payload.b", "payload.id", "payload.m", "payload.n", "payload.s", "payload.t"]);
  assert.deepEqual(fields({ i: 1.5 }), ["payload.i"]);
  assert.deepEqual(fields({ i: 6 }), ["payload.i"]);
  assert.deepEqual(fields({ i: 1, n: 3 }), ["payload.n"]);
});
test("required, null, unknown and forbidden fields", () => {
  assert.deepEqual(fields({}), ["payload.i"]);
  assert.deepEqual(fields({ i: null }), ["payload.i"]);
  assert.deepEqual(fields({ i: 1, s: null }), []);
  assert.deepEqual(fields({ i: 1, zzz: 1 }), ["payload.zzz"]);
  assert.ok(FORBIDDEN_FIELDS.has("body"));
  assert.deepEqual(fields({ i: 1, BODY: "x" }), ["payload.BODY"]);
});
test("cidFields and contractFor", () => {
  assert.deepEqual(cidFields(c), ["who"]);
  assert.equal(contractFor("nope", "x"), undefined);
});
test("no excluded (military) product has a contract", () => {
  for (const p of EXCLUDED_PRODUCTS) assert.equal(CONTRACTS[p], undefined, p);
});
