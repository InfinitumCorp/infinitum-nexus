import { test } from "node:test";
import assert from "node:assert/strict";
import { EideticService, releaseMilitaryMatch } from "./service.ts";

test("match returns empty scaffold", async () => {
  const s = new EideticService();
  const r = await s.match("test");
  assert.equal(r.length, 0);
});

test("a military match stays empty until consent and a person review it", () => {
  assert.throws(() => releaseMilitaryMatch({ consent: false, reviewer: "op-1" }), /consent/);
  assert.throws(() => releaseMilitaryMatch({ consent: true, reviewer: "  " }), /human review/);
  assert.deepEqual(releaseMilitaryMatch({ consent: true, reviewer: "op-1" }), []);
});
