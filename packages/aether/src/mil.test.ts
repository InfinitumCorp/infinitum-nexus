import { test } from "node:test";
import assert from "node:assert/strict";
import { createIdentity } from "./identity.ts";
import { MeshNode, type Delivered } from "./node.ts";
import { FLAG_MIL, MilNode, buildMilPacket, isMilPacket, milNode } from "./mil.ts";
import { buildPacket, decodePacket, encodePacket, verifyPacket, PacketType } from "./packet.ts";
import { SimNetwork } from "./sim/network.ts";

const text = (s: string) => new TextEncoder().encode(s);
const read = (b: Uint8Array) => new TextDecoder().decode(b);

/** A—B—C in a line: a only hears b, b only hears c. a and c are MIL nodes; b is the node under test. */
function line(makeB: (net: SimNetwork) => MeshNode) {
  const net = new SimNetwork({ range: 0.15, seed: 7 });
  const a = milNode(createIdentity(), net.add(0, 0), { now: net.now });
  const b = makeB(net);
  const c = milNode(createIdentity(), net.add(0.2, 0), { now: net.now });
  const inbox = [[] as Delivered[], [] as Delivered[], [] as Delivered[]];
  [a, b, c].forEach((node, i) => node.onMessage((m) => inbox[i]!.push(m)));
  return { net, a, b, c, inbox };
}

test("a MIL packet is relayed by a MIL node and reaches the far end", () => {
  const { net, a, c, inbox } = line((n) => milNode(createIdentity(), n.add(0.1, 0), { now: n.now }));
  a.sendMil(c.identity.publicKey, text("flash"));
  net.runUntil(net.time + 5_000);
  assert.equal(inbox[2]!.length, 1);
  assert.equal(read(inbox[2]![0]!.payload), "flash");
  assert.equal(inbox[1]!.length, 0, "b relays, does not deliver");
});

test("a plain packet sent from A is not relayed by a MIL node", () => {
  const { net, a, b, c, inbox } = line((n) => milNode(createIdentity(), n.add(0.1, 0), { now: n.now }));
  a.send(c.identity.publicKey, text("civilian"));
  net.runUntil(net.time + 5_000);
  assert.equal(inbox[2]!.length, 0, "c must not receive it");
  assert.ok(b instanceof MilNode);
  assert.equal(b.stats.dropped["non-mil"], 1);
  assert.equal(b.stats.forwarded, 0);
});

test("a MIL packet addressed to the MIL node is delivered to it", () => {
  const { net, a, b, inbox } = line((n) => milNode(createIdentity(), n.add(0.1, 0), { now: n.now }));
  a.sendMil(b.identity.publicKey, text("for b"));
  net.runUntil(net.time + 5_000);
  assert.equal(inbox[1]!.length, 1);
  assert.equal(read(inbox[1]![0]!.payload), "for b");
  assert.equal(inbox[2]!.length, 0, "addressed here, so not relayed");
  assert.equal(b.stats.dropped["non-mil"], 0);
});

test("a plain packet addressed to the MIL node is still delivered", () => {
  const { net, a, b, inbox } = line((n) => milNode(createIdentity(), n.add(0.1, 0), { now: n.now }));
  a.send(b.identity.publicKey, text("for b too"));
  net.runUntil(net.time + 5_000);
  assert.equal(inbox[1]!.length, 1);
  assert.equal(read(inbox[1]![0]!.payload), "for b too");
  assert.equal(b.stats.dropped["non-mil"], 0);
});

test("isMilPacket reads the flag off a decoded packet", () => {
  const alice = createIdentity();
  const bob = createIdentity();
  const mil = decodePacket(encodePacket(buildMilPacket(alice, bob.publicKey, text("flash"))));
  const plain = decodePacket(encodePacket(buildPacket(alice, bob.publicKey, text("hello"))));
  assert.equal(mil.flags, FLAG_MIL);
  assert.equal(isMilPacket(mil), true);
  assert.equal(plain.flags, 0);
  assert.equal(isMilPacket(plain), false);
});

test("a plain MeshNode in the same spot never counts non-mil drops", () => {
  const { net, a, c, inbox, b } = line((n) => new MeshNode(createIdentity(), n.add(0.1, 0), { now: n.now }));
  a.send(c.identity.publicKey, text("civilian"));
  net.runUntil(net.time + 5_000);
  assert.equal(inbox[2]!.length, 1, "a plain node still relays everything");
  assert.equal(b.stats.forwarded, 2, "the message and the receipt both crossed b");
  assert.equal(b.stats.dropped["non-mil"], 0);
  assert.equal(b.stats.dropped.malformed + b.stats.dropped.duplicate, 0);
});

test("mil: false keeps a MIL network node relaying plain packets too", () => {
  const { net, a, c, inbox } = line((n) => milNode(createIdentity(), n.add(0.1, 0), { now: n.now, mil: false }));
  a.send(c.identity.publicKey, text("civilian"));
  net.runUntil(net.time + 5_000);
  assert.equal(inbox[2]!.length, 1);
});

test("the MIL bit survives encode, decode and verify, also when relayed", () => {
  const alice = createIdentity();
  const bob = createIdentity();
  const built = buildMilPacket(alice, bob.publicKey, text("flash"), { ttl: 9, timestamp: 1_800_000_000_123 });
  assert.ok(!(built.flags & ~FLAG_MIL), "no other flag bits set");
  const bytes = encodePacket(built);
  assert.equal(bytes[4], FLAG_MIL, "the flag rides in the existing flags byte, bytes 4");
  const decoded = decodePacket(bytes);
  assert.equal(isMilPacket(decoded), true);
  assert.equal(decoded.ttl, 9);
  assert.equal(read(decoded.payload), "flash");
  assert.ok(verifyPacket(decoded));
  // A relay only lowers ttl / raises hops, which are unsigned: the flag and the signature hold.
  const relayed = decodePacket(encodePacket({ ...built, ttl: built.ttl - 1, hops: 1 }));
  assert.ok(isMilPacket(relayed));
  assert.ok(verifyPacket(relayed));
});

test("buildMilPacket carries the receipt type and a MIL receipt crosses a MIL node", () => {
  const { net, a, b, inbox } = line((n) => milNode(createIdentity(), n.add(0.1, 0), { now: n.now }));
  // A MIL packet delivered at b makes b sign a receipt for a with b's own buildPacket; it crosses b back.
  a.sendMil(b.identity.publicKey, text("for b"));
  net.runUntil(net.time + 5_000);
  const receipt = buildMilPacket(b.identity, a.identity.publicKey, new Uint8Array(16), { type: PacketType.Receipt });
  assert.equal(decodePacket(encodePacket(receipt)).type, PacketType.Receipt);
  assert.ok(isMilPacket(receipt));
  assert.equal(inbox[1]!.length, 1);
  assert.equal(b.stats.forwarded, 0);
});

test("a receipt a MIL node issues is itself a MIL packet, so peers relay it", () => {
  // a--b--c. The packet b delivers is addressed to b, so the receipt must come back across c.
  const { net, a, b, c } = line((n) => milNode(createIdentity(), n.add(0.1, 0), { now: n.now }));
  let acked: string | undefined;
  a.onReceipt((id) => (acked = id));
  const msgId = a.sendMil(b.identity.publicKey, text("confirm me"));
  net.runUntil(net.time + 5_000);

  assert.equal(acked, msgId, "the receipt crossed the MIL node between b and a");
  assert.equal(b.stats.sent, 1, "b issued exactly one receipt");
  assert.equal(c.stats.dropped["non-mil"], 0, "a plain receipt would have been refused at c");
});

test("buildMilPacket validates like buildPacket", () => {  const alice = createIdentity();
  assert.throws(() => buildMilPacket(alice, new Uint8Array(31), text("x")), /32-byte/);
  assert.throws(() => buildMilPacket(alice, alice.publicKey, text("x"), { ttl: 33 }), /ttl/);
});

test("the flag byte is signature-covered: clearing it after signing fails verification", () => {
  const alice = createIdentity();
  const p = buildMilPacket(alice, alice.publicKey, text("x"));
  const bytes = encodePacket(p);
  bytes[4] = 0;
  const decoded = decodePacket(bytes);
  assert.equal(isMilPacket(decoded), false);
  assert.ok(!verifyPacket(decoded));
});

test("an undefined reserved flag bit is still refused", () => {
  const alice = createIdentity();
  const bytes = encodePacket(buildPacket(alice, alice.publicKey, text("x")));
  bytes[4] = 0x02;
  assert.throws(() => decodePacket(bytes), /reserved/);
  bytes[4] = FLAG_MIL | 0x02;
  assert.throws(() => decodePacket(bytes), /reserved/);
});
