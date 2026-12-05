import { test } from "node:test";
import assert from "node:assert/strict";
import { FusionEngine, type Detection, type PictureEntry, type Sensor } from "./fusion.ts";
import { admitTrack, emptyStats, redactFor, toMilEvidence, MilPicture } from "./mil.ts";

const MIL_SENSOR: Sensor = { id: "radar-mil", kind: "radar", sigmaM: 5 };

/** Deterministic noise so tests don't flake. */
function noise(i: number): number {
  return Math.sin(i * 12.9898) * 1.5;
}

/** One scan of a target moving east at 10 m/s. */
function hit(k: number, sensorId = MIL_SENSOR.id): Detection {
  return { sensorId, t: k, x: 10 * k + noise(k), y: 100 + noise(k + 50), label: "vehicle" };
}

/** An entry with the fields `redactFor` reads. */
function entry(id: string, classification?: PictureEntry["classification"]): PictureEntry {
  const e: PictureEntry = {
    id,
    status: "confirmed",
    t: 0,
    position: [0, 0],
    velocity: [0, 0],
    speed: 0,
    headingDeg: 0,
    sigmaM: 1,
    sensors: [MIL_SENSOR.id],
    label: null,
  };
  if (classification) e.classification = classification;
  return e;
}

test("a MIL picture fuses like the civil engine and confirms after three hits", () => {
  const mil = new MilPicture(MIL_SENSOR);
  for (let k = 0; k < 3; k++) mil.ingest(MIL_SENSOR, [hit(k)], "RESTRICTED");

  const civil = new FusionEngine([MIL_SENSOR]);
  for (let k = 0; k < 3; k++) civil.ingest([hit(k)]);

  const pic = mil.picture();
  const civilPic = civil.picture();
  assert.equal(pic.length, 1);
  assert.equal(pic[0]!.status, "confirmed");
  assert.equal(pic[0]!.status, civilPic[0]!.status);
  assert.equal(pic[0]!.label, civilPic[0]!.label);
  assert.equal(pic[0]!.id, civilPic[0]!.id);
  assert.ok(Math.abs(pic[0]!.position[0] - civilPic[0]!.position[0]) < 1e-9);
  assert.equal(pic[0]!.classification, "RESTRICTED");
  assert.deepEqual(mil.sensors().map((s) => s.id), ["radar-mil"]);
  assert.deepEqual(mil.stats(), { UNCLASS: 0, RESTRICTED: 1, CONFIDENTIAL: 0 });
  assert.deepEqual(emptyStats(), { UNCLASS: 0, RESTRICTED: 0, CONFIDENTIAL: 0 });
});

test("a non-MIL sensor id is refused by the constructor", () => {
  assert.throws(
    () => new MilPicture({ id: "radar-1", kind: "radar", sigmaM: 5 }),
    /^Error: sensor radar-1 is not MIL-capable$/,
  );
});

test("foreign sensors cannot be ingested into the picture", () => {
  const mil = new MilPicture(MIL_SENSOR);
  assert.throws(
    () => mil.ingest({ id: "radar-1", kind: "radar", sigmaM: 5 }, [{ sensorId: "radar-1", t: 0, x: 0, y: 0 }], "UNCLASS"),
    /is not part of picture radar-mil/,
  );
});

test("redactFor releases by rank and is order independent", () => {
  const picture = [
    entry("a-UNCLASS", "UNCLASS"),
    entry("b-RESTRICTED", "RESTRICTED"),
    entry("c-CONFIDENTIAL", "CONFIDENTIAL"),
  ];

  // Lowest release first: it keeps only the lowest rank; CONFIDENTIAL clears all.
  assert.deepEqual(redactFor(picture, "UNCLASS").map((e) => e.id), ["a-UNCLASS"]);
  assert.deepEqual(redactFor(picture, "RESTRICTED").map((e) => e.id), ["a-UNCLASS", "b-RESTRICTED"]);
  assert.deepEqual(redactFor(picture, "CONFIDENTIAL").map((e) => e.id), ["a-UNCLASS", "b-RESTRICTED", "c-CONFIDENTIAL"]);

  // Order in, order out: reversing the picture reverses the release, nothing else.
  assert.deepEqual(redactFor([...picture].reverse(), "RESTRICTED").map((e) => e.id), ["b-RESTRICTED", "a-UNCLASS"]);
});

test("an unmarked entry counts as UNCLASS and the picture redacts to its own marks", () => {
  assert.equal(redactFor([entry("plain")], "UNCLASS").length, 1);
  const mil = new MilPicture(MIL_SENSOR);
  // The first track confirms; a second target far away arrives held at CONFIDENTIAL.
  for (let k = 0; k < 4; k++) mil.ingest(MIL_SENSOR, [hit(k)], "UNCLASS");
  const far = (k: number): Detection => ({ sensorId: MIL_SENSOR.id, t: k, x: 9_000 + 10 * k, y: 100 });
  for (let k = 4; k < 7; k++) mil.ingest(MIL_SENSOR, [hit(k), far(k)], "CONFIDENTIAL");

  assert.equal(mil.picture().length, 2);
  assert.deepEqual(mil.redacted("UNCLASS").map((e) => e.id), ["ARG-0001"]);
  assert.deepEqual(mil.redacted("CONFIDENTIAL").map((e) => e.id), ["ARG-0001", "ARG-0002"]);
  assert.deepEqual(mil.stats(), { UNCLASS: 1, RESTRICTED: 0, CONFIDENTIAL: 1 });
});

test("toMilEvidence signs the release and changes hash with the classification", () => {
  const picture = [entry("a-UNCLASS"), entry("b-RESTRICTED", "RESTRICTED")];
  const ev = toMilEvidence(picture, "CONFIDENTIAL");
  assert.equal(ev.edition, "argus-mil");
  assert.equal(ev.classification, "CONFIDENTIAL");
  assert.equal(ev.count, 2);
  assert.match(ev.sha256, /^[0-9a-f]{64}$/);
  assert.ok(!Number.isNaN(Date.parse(ev.takenAt)));

  const takenAt = "2026-12-05T00:00:00.000Z";
  const atUnclass = toMilEvidence(picture, "UNCLASS", takenAt);
  const atRestricted = toMilEvidence(picture, "RESTRICTED", takenAt);
  const atConfidential = toMilEvidence(picture, "CONFIDENTIAL", takenAt);
  assert.equal(atUnclass.count, 1);
  assert.equal(atUnclass.takenAt, takenAt);
  assert.notEqual(atRestricted.sha256, atConfidential.sha256);
  assert.notEqual(atUnclass.sha256, atConfidential.sha256);
  assert.equal(atRestricted.sha256, toMilEvidence(picture, "RESTRICTED", takenAt).sha256, "hash is stable");
});

test("admitTrack gates external tracks at RESTRICTED and admits unit tracks", () => {
  const rejected = admitTrack({ classification: "UNCLASS" }, "external");
  assert.equal(rejected.admitted, false);
  assert.match(rejected.reason ?? "", /external track at UNCLASS needs RESTRICTED/);
  assert.equal(admitTrack({}, "external").admitted, false, "no mark is UNCLASS");

  assert.deepEqual(admitTrack({ classification: "CONFIDENTIAL" }, "external"), { admitted: true });
  assert.deepEqual(admitTrack({ classification: "RESTRICTED" }, "external"), { admitted: true });
  assert.deepEqual(admitTrack({ classification: "UNCLASS" }, "unit"), { admitted: true });
  assert.deepEqual(admitTrack({}, "unit"), { admitted: true });
});
