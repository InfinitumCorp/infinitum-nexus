import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createIdentity, exportPublicKey, importPublicKey, pair, type PairingKeys } from "./pairing.ts";
import {
  MIL_EPOCH_LABEL,
  checkShortSas,
  createMilUsageMeter,
  deriveMilKeys,
  epochKey,
  milPairingCode,
  proveWipe,
  shortSasVerdict,
} from "./mil.ts";
import * as eon from "./index.ts";

function pairTwo() {
  const wearable = createIdentity("eon-mil-1");
  const phone = createIdentity("phone-mil-1");
  const kw = pair(wearable, importPublicKey(exportPublicKey(phone)));
  const kp = pair(phone, importPublicKey(exportPublicKey(wearable)));
  return { kw, kp };
}

const CODE_ALPHABET = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$/;

test("MIL is exported from the package index", () => {
  assert.equal(eon.MIL_EPOCH_LABEL, "E(O)N MIL epoch");
  for (const fn of [eon.epochKey, eon.deriveMilKeys, eon.milPairingCode, eon.checkShortSas, eon.proveWipe, eon.createMilUsageMeter]) {
    assert.equal(typeof fn, "function");
  }
});

test("both sides of a pair derive the same link id and epoch key", () => {
  const { kw, kp } = pairTwo();
  assert.equal(kw.linkId, kp.linkId);
  assert.ok(kw.sendKey.equals(kp.receiveKey));
  for (const epoch of [0, 1, 2, 7]) assert.ok(epochKey(kw.linkId, epoch).equals(epochKey(kp.linkId, epoch)));
  assert.equal(MIL_EPOCH_LABEL, "E(O)N MIL epoch");
});

test("epoch 0 reproduces the pair keys", () => {
  const { kw, kp } = pairTwo();
  const kw0 = deriveMilKeys(kw, 0);
  assert.ok(kw0.milSendKey.equals(kw.sendKey));
  assert.ok(kw0.milReceiveKey.equals(kw.receiveKey));
  assert.equal(kw0.milSendKey.length, 64);
  const kp0 = deriveMilKeys(kp, 0);
  assert.ok(kw0.milSendKey.equals(kp0.milReceiveKey));
  assert.ok(kw0.milReceiveKey.equals(kp0.milSendKey));
  // A copy, so mutating it cannot corrupt the pair.
  kw0.milSendKey.fill(0);
  assert.notDeepEqual(kw.sendKey, kw0.milSendKey);
});

test("epochs 1 and 2 differ from epoch 0 and from each other", () => {
  const { kw, kp } = pairTwo();
  const k0 = deriveMilKeys(kw, 0);
  const k1 = deriveMilKeys(kw, 1);
  const k2 = deriveMilKeys(kw, 2);
  const all = [k0.milSendKey, k0.milReceiveKey, k1.milSendKey, k1.milReceiveKey, k2.milSendKey, k2.milReceiveKey];
  const seen = new Set(all.map((b) => b.toString("hex")));
  assert.equal(seen.size, 6);
  for (const k of [k1, k2]) {
    assert.equal(k.milSendKey.length, 64);
    assert.equal(k.milReceiveKey.length, 64);
  }
  // Both sides still agree after rotation, and directions stay crossed.
  const kp1 = deriveMilKeys(kp, 1);
  assert.ok(k1.milSendKey.equals(kp1.milReceiveKey));
  assert.ok(k1.milReceiveKey.equals(kp1.milSendKey));
  assert.ok(!k1.milSendKey.equals(k1.milReceiveKey));
});

test("epochKey is HMAC-SHA512 of the labelled epoch keyed by the link id", () => {
  const linkId = "00112233445566778899aabbccddeeff";
  // HMAC via crypto's own API, built independently of the implementation.
  const expected = createHmac("sha512", Buffer.from(linkId, "hex")).update(`${MIL_EPOCH_LABEL}:3`).digest();
  assert.ok(epochKey(linkId, 3).equals(expected));
  assert.ok(!epochKey(linkId, 3).equals(epochKey(linkId, 4)));
  assert.ok(!epochKey(linkId, 3).equals(epochKey("ffeeddccbbaa99887766554433221100", 3)));
});

test("epochKey rejects bad link ids and bad epochs", () => {
  for (const bad of ["", "abc", "zz", "0011zz"]) assert.throws(() => epochKey(bad, 0), /link id/);
  for (const bad of [-1, 0.5, NaN, Infinity]) assert.throws(() => epochKey("00112233", bad), /epoch/);
  assert.throws(() => epochKey("", 0), /empty/);
});

test("deriveMilKeys validates its inputs", () => {
  const { kw } = pairTwo();
  assert.throws(() => deriveMilKeys({ ...kw, linkId: "" }, 1), /empty/);
  assert.throws(() => deriveMilKeys(kw, -1), /epoch/);
  assert.throws(() => deriveMilKeys(kw, 1.5), /epoch/);
});

test("both sides derive the same pairing code", () => {
  const { kw, kp } = pairTwo();
  assert.equal(milPairingCode(kw), milPairingCode(kp));
  assert.equal(milPairingCode(kw), milPairingCode(kw));
});

test("different links give different pairing codes", () => {
  const a = pairTwo().kw;
  const b = pairTwo().kw;
  assert.notEqual(a.linkId, b.linkId);
  assert.notEqual(milPairingCode(a), milPairingCode(b));
  // Link ids are hex, so one hex nibble apart is the closest possible neighbour.
  const near: PairingKeys = { ...a, linkId: (a.linkId[0] === "0" ? "1" : "0") + a.linkId.slice(1) };
  assert.ok(near.linkId.length >= 8);
  assert.notEqual(milPairingCode(a), milPairingCode(near));
});

test("the pairing code is 4x4 uppercase from the unambiguous set", () => {
  for (let i = 0; i < 40; i++) {
    const code = milPairingCode(pairTwo().kw);
    assert.equal(code.length, 16);
    assert.match(code, CODE_ALPHABET);
    assert.doesNotMatch(code, /[IO01]/);
  }
});

test("milPairingCode refuses a missing or too-short link id", () => {
  const { kw } = pairTwo();
  assert.throws(() => milPairingCode({ ...kw, linkId: "" }), /empty/);
  assert.throws(() => milPairingCode({ ...kw, linkId: "abcd" }), /too short/);
});

test("checkShortSas accepts an exact, case-insensitive or spaced code", () => {
  const expected = "ABCDEFGH2345WXYZ";
  assert.deepEqual(checkShortSas(expected, expected), { input: expected, nearMiss: false, ok: true });
  assert.equal(checkShortSas(expected, expected.toLowerCase()).ok, true);
  assert.equal(checkShortSas(expected, "abcd efgh 2345 wxyz").ok, true);
  assert.equal(checkShortSas(expected, " AB CD EF GH 23 45 WX YZ ").ok, true);
});

test("checkShortSas flags a one-character-off input as a near miss, not ok", () => {
  const expected = "ABCDEFGH2345WXYZ";
  const oneOff = [
    "ABCDEFGH2345WXY7", // substitution
    "ABCDEFGH2345WXYZY", // insertion
    "ABCDEFG2345WXYZ", // deletion
    "abcd efgh 2345 wxy7", // substitution with spaces and case
  ];
  for (const input of oneOff) {
    const res = checkShortSas(expected, input);
    assert.equal(res.ok, false, input);
    assert.equal(res.nearMiss, true, input);
    assert.equal(res.input, input);
    assert.equal(shortSasVerdict(res), "ask-again");
  }
});

test("checkShortSas rejects a far input with no near miss", () => {
  const expected = "ABCDEFGH2345WXYZ";
  for (const input of ["QQQQQQQQQQQQQQQQ", "ZZZZZZZZZZZZZZZZ", "ABCDEFGH2345", "", "ABC"]) {
    const res = checkShortSas(expected, input);
    assert.equal(res.ok, false, input);
    assert.equal(res.nearMiss, false, input);
    assert.equal(shortSasVerdict(res), "reject");
  }
  assert.equal(shortSasVerdict(checkShortSas(expected, expected)), "accept");
  assert.throws(() => checkShortSas("", "ABC"), /empty/);
});

test("proveWipe is stable for the same material", () => {
  const a = proveWipe("eon-mil-1", ["link:aabbccdd", Buffer.from("epoch-1")], "2026-01-02T03:04:05.000Z");
  const b = proveWipe("eon-mil-1", ["link:aabbccdd", Buffer.from("epoch-1")], "2026-01-02T03:04:05.000Z");
  assert.deepEqual(a, b);
  assert.equal(a.device, "eon-mil-1");
  assert.equal(a.at, "2026-01-02T03:04:05.000Z");
  assert.match(a.sha256, /^[0-9a-f]{64}$/);
  // The hash covers exactly the ordered material, length-prefixed.
  const want = createHash("sha256")
    .update(`E(O)N MIL wipe:eon-mil-1:2:`)
    .update(`${"link:aabbccdd".length}:link:aabbccdd`)
    .update(`${"epoch-1".length}:epoch-1`)
    .digest("hex");
  assert.equal(a.sha256, want);
  assert.equal(proveWipe("eon-mil-1", ["a"]).sha256, proveWipe("eon-mil-1", [Buffer.from("a")]).sha256);
});

test("proveWipe differs for different material and different order", () => {
  const base = proveWipe("eon-mil-1", ["a", "b"]).sha256;
  assert.notEqual(base, proveWipe("eon-mil-1", ["b", "a"]).sha256);
  assert.notEqual(base, proveWipe("eon-mil-1", ["a", "c"]).sha256);
  assert.notEqual(base, proveWipe("eon-mil-1", ["a"]).sha256);
  assert.notEqual(base, proveWipe("eon-mil-1", ["a", "b", ""]).sha256);
  assert.notEqual(base, proveWipe("eon-mil-2", ["a", "b"]).sha256);
  // Length prefixes, so "ab"+"" differs from "a"+"b".
  assert.notEqual(proveWipe("d", ["ab", ""]).sha256, proveWipe("d", ["a", "b"]).sha256);
  assert.throws(() => proveWipe("", ["a"]), /empty/);
  assert.throws(() => proveWipe("d", [], "not a date"), /date/);
});

test("the MIL meter starts at epoch 1 and counts aggregates", () => {
  const m = createMilUsageMeter();
  assert.equal(m.milEpoch, 1);
  m.add(3, { voice: 2, text: 1 }, 90);
  m.frame("control");
  m.start("s1");
  m.end("s1");
  // Three counted directly, one ended through start/end.
  assert.deepEqual(m.totals(), { sessionCount: 4, durationSec: 90, framesByKind: { voice: 2, text: 1, control: 1 }, aborted: 0 });
  assert.deepEqual(m.byEpoch(), [
    { epoch: 1, sessionCount: 4, durationSec: 90, framesByKind: { voice: 2, text: 1, control: 1 }, aborted: 0 },
  ]);
  // Mutating the snapshot must not touch the meter.
  m.totals().framesByKind.voice = 99;
  assert.equal(m.totals().framesByKind.voice, 2);
});

test("rotate goes to epoch 2 without zeroing totals", () => {
  const m = createMilUsageMeter();
  m.add(4, { voice: 4 }, 40);
  m.rotate();
  assert.equal(m.milEpoch, 2);
  const totals = m.totals();
  assert.equal(totals.sessionCount, 4);
  assert.equal(totals.durationSec, 40);
  assert.equal(totals.framesByKind.voice, 4);
  m.add(1, { text: 2 }, 10);
  assert.equal(m.totals().sessionCount, 5);
  assert.deepEqual(
    m.byEpoch().map((r) => [r.epoch, r.sessionCount, r.framesByKind.text]),
    [
      [1, 4, 0],
      [2, 1, 2],
    ],
  );
  m.rotate();
  assert.equal(m.milEpoch, 3);
  assert.equal(m.totals().sessionCount, 5);
  // An aborted session counts to the current epoch only, never as a session.
  m.start("x");
  m.abort("x");
  assert.equal(m.totals().aborted, 1);
  assert.equal(m.byEpoch()[2]!.aborted, 1);
  assert.equal(m.totals().sessionCount, 5);
  assert.throws(() => m.abort("x"), /not open/);
  m.start("y");
  assert.throws(() => m.start("y"), /already open/);
});

test("the MIL meter rejects negative counts and leaves totals alone", () => {
  const m = createMilUsageMeter();
  m.add(2, { voice: 1 }, 20);
  const before = m.totals();
  assert.throws(() => m.add(-1), /negative/);
  assert.throws(() => m.add(1, { voice: -2 }), /negative/);
  assert.throws(() => m.add(1, {}, -5), /negative/);
  assert.throws(() => m.add(0.5), /integer/);
  assert.throws(() => m.add(NaN), /finite/);
  assert.deepEqual(m.totals(), before);
  assert.throws(() => m.start(""), /empty/);
});
