import { test } from "node:test";
import assert from "node:assert/strict";
import { HARDWARE_CATALOG } from "./catalog.ts";
import {
  MIL_EXTRA_COMMANDS,
  MIL_VARIANTS,
  checkedMilTask,
  isMilPhysical,
  milDock,
  milVariantOf,
  type MilHardwareProductId,
} from "./mil.ts";

const VARIANTS = Object.values(MIL_VARIANTS);

test("every variant's id is `${base}-MIL` and its edition `${base}-mil`", () => {
  assert.equal(VARIANTS.length, 5);
  for (const v of VARIANTS) {
    assert.equal(v.id, `${v.base}-MIL`);
    assert.equal(v.edition.toLowerCase(), `${v.base}-mil`.toLowerCase());
    assert.equal(v.edition, v.edition.toLowerCase());
    assert.ok(v.differences.length > 0, `${v.id} declares no difference`);
  }
});

test("every base owns exactly one variant and hasMilEdition agrees", () => {
  for (const v of VARIANTS) {
    assert.equal(milVariantOf(v.base)?.id, v.id);
    assert.equal(HARDWARE_CATALOG[v.base].hasMilEdition, true, v.base);
  }
  assert.equal(milVariantOf("E(O)N"), undefined);
  assert.equal(milVariantOf(">_ARGUS"), undefined);
});

test("MIL keeps every civil command and adds commands of its own", () => {
  for (const v of VARIANTS) {
    const civil = HARDWARE_CATALOG[v.base].commands;
    const extra = MIL_EXTRA_COMMANDS[v.id];
    assert.ok(extra.length > 0, `${v.id} adds nothing`);
    for (const c of extra) assert.ok(!civil.includes(c), `${v.id}: ${c} shadows a civil command`);
  }
});

test("isMilPhysical narrows MIL platforms only", () => {
  assert.equal(isMilPhysical("DAEMON-MIL"), true);
  assert.equal(isMilPhysical("Flower-MIL"), true);
  assert.equal(isMilPhysical("DAEMON"), false);
  assert.equal(isMilPhysical("E(O)N"), false);
  assert.equal(isMilPhysical("toString"), false);
  assert.equal(isMilPhysical(""), false);
});

test("every MIL command needs approval, civil ones included", () => {
  const launch = checkedMilTask("DAEMON-MIL", "launch");
  assert.equal(launch.needsApproval, true);
  assert.equal(launch.variant, "DAEMON-MIL");
  assert.equal(launch.edition, "daemon-mil");
  assert.equal(launch.command, "launch");

  // "status" is not approval-gated on civil Flower; on Flower-MIL it is.
  const status = checkedMilTask("Flower-MIL", "status");
  assert.equal(status.needsApproval, true);
  assert.equal(status.product, "Flower-MIL");
  assert.equal(status.variant, "Flower-MIL");
  assert.equal(status.edition, "flower-mil");

  for (const v of VARIANTS) {
    for (const c of [...HARDWARE_CATALOG[v.base].commands, ...MIL_EXTRA_COMMANDS[v.id]]) {
      assert.equal(checkedMilTask(v.id, c).needsApproval, true, `${v.id}: ${c}`);
    }
  }
});

test("checkedMilTask still rejects unknown commands and keeps the civil acceptance list", () => {
  assert.throws(() => checkedMilTask("SLUG-MIL", "launch"), /does not accept/);
  assert.throws(() => checkedMilTask("POLLEN-MIL", "self_test"), /does not accept/);
  assert.throws(() => checkedMilTask("Flower-MIL", "drive_to"), /does not accept/);
  // legal civil command on the wrong platform: the error names the accept list.
  assert.throws(() => checkedMilTask("ORBIS-MIL", "patrol_route"), /accepts: launch, inspect/);
});

test("milDock charges the worst battery first on the soonest-free pad", () => {
  const arrivals = [
    { platform: "DAEMON-MIL", batteryPct: 80 },
    { platform: "SLUG-MIL", batteryPct: 12 },
    { platform: "ORBIS-MIL", batteryPct: 45 },
  ] as const;
  const got = milDock("Flower-MIL", arrivals, 2);
  assert.deepEqual(got, [
    { pad: 0, platform: "SLUG-MIL", batteryPct: 12 },
    { pad: 1, platform: "ORBIS-MIL", batteryPct: 45 },
    { pad: 0, platform: "DAEMON-MIL", batteryPct: 80 },
  ]);
  const batteries = got.map((a) => a.batteryPct);
  assert.deepEqual(batteries, [...batteries].sort((a, b) => a - b));
  // pads fill soonest-first: pad 0 before pad 1, then pad 0 again.
  assert.deepEqual(got.map((a) => a.pad), [0, 1, 0]);
});

test("milDock never leaves a pad idle while the pad limit allows it", () => {
  const many = ["DAEMON-MIL", "SLUG-MIL", "ORBIS-MIL", "POLLEN-MIL", "DAEMON-MIL"] as const;
  const got = milDock("Flower-MIL", many.map((platform, i) => ({ platform, batteryPct: 50 - i })), 3);
  assert.equal(got.length, 5);
  assert.deepEqual(got.map((a) => a.pad), [0, 1, 2, 0, 1]);
  assert.deepEqual(milDock("Flower-MIL", [], 2), []);
});

test("milDock needs the MIL base station", () => {
  const arrivals = [{ platform: "DAEMON-MIL", batteryPct: 50 }] as const;
  assert.throws(() => milDock("Flower", arrivals, 2), /not the MIL base station/);
  assert.throws(() => milDock("Flower", [], 2), /not the MIL base station/);
});

test("milDock rejects civil platforms arriving at the MIL base", () => {
  assert.throws(
    () => milDock("Flower-MIL", [
      { platform: "DAEMON-MIL", batteryPct: 50 },
      { platform: "DAEMON" as MilHardwareProductId, batteryPct: 40 },
    ], 2),
    /not a MIL platform/,
  );
  assert.throws(() => milDock("Flower-MIL", [{ platform: "POLLEN", batteryPct: 4 }], 1), /POLLEN is not a MIL platform/);
});

test("milDock rejects a pad count below one", () => {
  const arrivals = [{ platform: "DAEMON-MIL", batteryPct: 50 }] as const;
  assert.throws(() => milDock("Flower-MIL", arrivals, 0), /pads must be an integer >= 1/);
  assert.throws(() => milDock("Flower-MIL", [], -1), /pads must be an integer >= 1/);
  assert.throws(() => milDock("Flower-MIL", [], 1.5), /pads must be an integer >= 1/);
});
