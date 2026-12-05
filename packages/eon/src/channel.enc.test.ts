/**
 * 512-bit conversion of the secure channel.
 *
 * A v1 frame is built here by hand from the pre-change layout (one
 * AES-256-GCM layer under the direction's first 32 bytes, AAD = link|kind|
 * counter) rather than by calling the channel's own v1 writer, so the legacy
 * branch is checked against the old format itself.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import { createIdentity, exportPublicKey, importPublicKey, pair, PAIR_KEY_BYTES, type PairingKeys } from "./pairing.ts";
import { SecureChannel, type EonFrame, type FrameKind } from "./channel.ts";
import { deriveMilKeys } from "./mil.ts";

function paired() {
  const wearable = createIdentity("eon-enc-1");
  const phone = createIdentity("phone-enc-1");
  const kw = pair(wearable, importPublicKey(exportPublicKey(phone)));
  const kp = pair(phone, importPublicKey(exportPublicKey(wearable)));
  return { kw, kp, w: new SecureChannel(kw), p: new SecureChannel(kp) };
}

const V2 = "v2:";

const nonce = (counter: number): Buffer => {
  const n = Buffer.alloc(12);
  n.writeUIntBE(counter, 6, 6);
  return n;
};

const aad = (linkId: string, kind: FrameKind, counter: number): Buffer => Buffer.from(`${linkId}|${kind}|${counter}`, "utf8");

function decode(sealed: string): Buffer {
  assert.ok(sealed.startsWith(V2), "v2 frames carry the version marker");
  return Buffer.from(sealed.slice(V2.length), "base64");
}

function flip(b: Buffer, at: number, bit: number): Buffer {
  const out = Buffer.from(b);
  out[at] = out[at]! ^ bit;
  return out;
}

/** The pre-change layout, reproduced independently of the channel. */
function sealV1(keys: PairingKeys, kind: FrameKind, counter: number, plain: string): EonFrame {
  const cipher = createCipheriv("aes-256-gcm", keys.sendKey.subarray(0, 32), nonce(counter));
  cipher.setAAD(aad(keys.linkId, kind, counter));
  const ct = Buffer.concat([cipher.update(Buffer.from(plain, "utf8")), cipher.final(), cipher.getAuthTag()]);
  return { linkId: keys.linkId, kind, counter, sealed: ct.toString("base64") };
}

test("pair keys are 512 bits and differ per direction", () => {
  const { kw, kp } = paired();
  for (const k of [kw, kp]) {
    assert.equal(k.sendKey.length, PAIR_KEY_BYTES);
    assert.equal(k.receiveKey.length, PAIR_KEY_BYTES);
    assert.equal(PAIR_KEY_BYTES, 64);
  }
  assert.ok(!kw.sendKey.equals(kw.receiveKey));
  // No 32-byte half of any direction collides with another.
  const halves = [kw.sendKey, kw.receiveKey, kp.sendKey, kp.receiveKey].flatMap((k) => [k.subarray(0, 32), k.subarray(32)]);
  for (const a of [kw.sendKey, kw.receiveKey].flatMap((k) => [k.subarray(0, 32), k.subarray(32)])) {
    for (const b of halves) if (!a.equals(b)) assert.ok(!a.equals(b));
  }
});

test("a sealed frame hides the plaintext and is marked v2", () => {
  const { w } = paired();
  const plain = "rendezvous at the north gate";
  const frame = w.seal("text", plain);
  assert.ok(frame.sealed.startsWith(V2));
  assert.ok(!frame.sealed.includes(plain));
  assert.ok(!Buffer.from(frame.sealed, "base64").includes(Buffer.from(plain)));
  // The frame shape itself is unchanged.
  assert.deepEqual(Object.keys(frame).sort(), ["counter", "kind", "linkId", "sealed"]);
});

test("the 512-bit cascade round-trips a text and a binary frame", () => {
  const { w, p } = paired();
  const text = w.seal("text", "hold the line");
  assert.equal(p.openText(text), "hold the line");
  const voice = Buffer.from([0, 1, 2, 3, 254, 255]);
  assert.deepEqual(w.open(p.seal("voice", voice)), voice);
  // Two layers, two tags: iv, tag, tag and at least one ciphertext byte.
  const body = decode(text.sealed);
  assert.ok(body.length >= 12 + 16 + 16 + 1);
});

test("a v2 frame under the counter nonce differs on every seal", () => {
  const { w } = paired();
  const a = w.seal("text", "same");
  const b = w.seal("text", "same");
  assert.notEqual(a.sealed, b.sealed);
  assert.equal(a.counter, 0);
  assert.equal(b.counter, 1);
});

test("tampering with any part of a v2 frame fails", () => {
  const { w, kw, kp } = paired();
  const frame = w.seal("text", "authentic");
  const body = decode(frame.sealed);
  // iv, both tags and ciphertext: each edit must break a tag. Fresh receivers
  // keep the counter rule out of the way.
  const probes = [
    flip(body, 0, 0x01),
    flip(body, 13, 0x80),
    flip(body, 30, 0x01),
    flip(body, body.length - 1, 0xff),
  ];
  for (const probe of probes) {
    assert.throws(() => new SecureChannel(kp).open({ ...frame, sealed: V2 + probe.toString("base64") }));
  }
  // The same byte edits on a v1 frame still fail, so the old layout is authenticated too.
  const legacy = sealV1(kw, "text", 0, "authentic");
  assert.throws(() => new SecureChannel(kp).open({ ...legacy, sealed: flip(Buffer.from(legacy.sealed, "base64"), 0, 0xff).toString("base64") }));
  // A stripped marker must not be read as v1; truncation and a wrong kind also fail.
  assert.throws(() => new SecureChannel(kp).open({ ...frame, sealed: body.toString("base64") }));
  assert.throws(() => new SecureChannel(kp).open({ ...frame, sealed: V2 + body.subarray(0, 20).toString("base64") }));
  assert.throws(() => new SecureChannel(kp).open({ ...frame, kind: "voice" }));
});

test("a frame sealed in the legacy v1 layout still opens", () => {
  const { kw, kp } = paired();
  const p = new SecureChannel(kp);
  // Every kind, in order, through the reader that has moved on.
  assert.equal(p.openText(sealV1(kw, "text", 0, "sealed before the change")), "sealed before the change");
  assert.deepEqual(p.open(sealV1(kw, "voice", 1, "two")), Buffer.from("two"));
  assert.throws(() => p.open(sealV1(kw, "text", 0, "sealed before the change")), /replayed/);
});

test("a v2 frame and a v1 frame share one replay counter", () => {
  const { kw, kp } = paired();
  const p = new SecureChannel(kp);
  // p has accepted counter 0 only. The peer's next frame is counter 1, sealed as v2.
  const peer = new SecureChannel(kw);
  const first = peer.seal("text", "old");
  assert.equal(p.openText(first), "old");
  assert.equal(p.openText(peer.seal("text", "new")), "new");
  // Both formats draw on the same counter, so an old one cannot come back.
  assert.throws(() => p.open(sealV1(kw, "text", 1, "old again")), /replayed/);
});

test("a v1 writer still serves a peer that has not been upgraded", () => {
  const { kw, kp } = paired();
  const frame = new SecureChannel(kw, { version: "v1" }).seal("text", "downlevel");
  assert.ok(!frame.sealed.startsWith(V2));
  assert.equal(new SecureChannel(kp).openText(frame), "downlevel");
});

test("the channel refuses key material that is not 64 bytes", () => {
  const { kw, kp } = paired();
  // A short send key cannot drive the cascade.
  const short = new SecureChannel({ ...kw, sendKey: kw.sendKey.subarray(0, 32) });
  assert.throws(() => short.seal("text", "x"), /64-byte/);
  // A short receive key is rejected the same way when a v2 frame needs both halves.
  const good = new SecureChannel(kw).seal("text", "x");
  const weak = new SecureChannel({ ...kp, receiveKey: kp.receiveKey.subarray(0, 32) });
  assert.throws(() => weak.open(good), /64-byte/);
});

test("MIL epoch 0 still reproduces the pair keys, now at 64 bytes", () => {
  const { kw, kp } = paired();
  const kw0 = deriveMilKeys(kw, 0);
  assert.equal(kw0.milSendKey.length, 64);
  assert.equal(kw0.milReceiveKey.length, 64);
  assert.ok(kw0.milSendKey.equals(kw.sendKey));
  assert.ok(kw0.milReceiveKey.equals(kw.receiveKey));
  // Still crossed between the sides, and still a usable 512-bit channel key.
  const kp0 = deriveMilKeys(kp, 0);
  assert.ok(kw0.milSendKey.equals(kp0.milReceiveKey));
  const frame = new SecureChannel({ ...kp, sendKey: kp0.milSendKey, receiveKey: kp0.milReceiveKey }).seal("text", "mil");
  assert.equal(new SecureChannel({ ...kw, sendKey: kw0.milSendKey, receiveKey: kw0.milReceiveKey }).openText(frame), "mil");
});
