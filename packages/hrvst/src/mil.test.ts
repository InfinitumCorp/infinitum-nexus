import { test } from "node:test";
import assert from "node:assert/strict";
import { militaryHold } from "./mil.ts";
import { createPacket } from "./packet.ts";

const packet = { ...createPacket("cid:w", "application/json", "h"), product: "odin", source: "location" as const, permittedUses: ["public_stats" as const] };

test("military products stay out of the exchange until a person reviews a consented hold", () => {
  assert.throws(() => militaryHold({ product: "spectre", consent: true, reviewer: "op-1" }), /not an HRVST military product/);
  assert.deepEqual(militaryHold({ product: "odin", consent: false, reviewer: "op-1", packet }), {
    product: "odin",
    exchange: false,
    released: false,
    reason: "consent required",
  });
  assert.equal(militaryHold({ product: "aether", consent: true, packet }).reason, "human review required");
  const released = militaryHold({ product: "eon", consent: true, reviewer: "op-1", packet });
  assert.equal(released.released, true);
  assert.equal(released.exchange, false);
  assert.equal(released.reviewer, "op-1");
});
