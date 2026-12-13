import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareAnchor } from "./anchoring.ts";
import { hashesForPublicAnchor, preparePublicAnchor } from "./mil.ts";

test("a MIL ledger record stays off the public anchor", () => {
  const entries = [
    { hash: "a".repeat(64), payload: { classification: "civil" } },
    { hash: "b".repeat(64), payload: { classification: "mil" } },
  ];
  assert.deepEqual(hashesForPublicAnchor(entries), ["a".repeat(64)]);
  const pub = preparePublicAnchor(entries);
  const all = prepareAnchor(entries.map((entry) => entry.hash));
  assert.equal(pub.chain, "base");
  assert.notEqual(pub.root, all.root);
  assert.equal(pub.root, prepareAnchor(["a".repeat(64)]).root);
});
