import { test } from "node:test";
import assert from "node:assert/strict";
import { exportSpectreMil, spectreMilSubject } from "./mil.ts";

test("a Spectre MIL export stays local and does not call the public collector", async () => {
  assert.deepEqual(spectreMilSubject(), { reportsToExchange: false, earnsRewards: false, publicMaterial: false });
  let called = 0;
  const result = await exportSpectreMil("cid_operator", {
    collect: () => {
      called += 1;
      return { datasetId: "should-not-exist" };
    },
  });
  assert.equal(result.delivered, false);
  assert.match(result.reason ?? "", /MIL-08/);
  assert.equal(called, 0);
});
