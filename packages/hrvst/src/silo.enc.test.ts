import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DropLog } from "./drop.ts";
import { createPacket, type HarvestPacket } from "./packet.ts";
import { SinkTransport, Outbox } from "./push.ts";
import { PersonalSilo, SiloEntryError, SiloFullError, type StoredPacket } from "./silo.ts";

const SECRET = randomBytes(64);
/**
 * A sealed payload is base64, so the if512 magic shows as this prefix, never as the bare word. The
 * magic's own base64 pads to `SUY1MTI=`, but it is followed by more bytes in a real payload, so the
 * prefix to test is the six unpadded characters.
 */
const SEALED = Buffer.from("IF512", "ascii").toString("base64").replace(/=+$/, "");

/** A kept-looking packet with one telltale value the ciphertext must not contain. */
function packet(id: string, owner = "cid:alice", observedAt = "2026-12-01T00:00:00.000Z", extra: Record<string, unknown> = {}): HarvestPacket {
  return { ...createPacket(owner, "image/jpeg", `provenance-${id}`), id, observedAt, payload: { note: `tell-tale-${id}`, ...extra } };
}

/** Reach past the public surface into the stored map, the way the tests need to tamper. */
function raw(silo: PersonalSilo): Map<string, Map<string, { stored: Record<string, unknown>; bytes: number }>> {
  return (silo as unknown as { byOwner: Map<string, Map<string, { stored: Record<string, unknown>; bytes: number }>> }).byOwner;
}

test("a kept entry no longer contains the plaintext payload", () => {
  const silo = new PersonalSilo(1_000_000, SECRET);
  const p = packet("a1");
  silo.keep(p);
  const stored = silo.stored("cid:alice", "a1") as StoredPacket | undefined;
  assert.ok(stored);
  assert.equal(typeof stored.payload, "string");
  assert.ok((stored.payload as string).startsWith(SEALED), "the payload is sealed with the if512 format");
  const rawJson = JSON.stringify(stored);
  assert.ok(!rawJson.includes("tell-tale-a1"));
  assert.ok(!rawJson.includes("provenance-a1"));
  assert.deepEqual(silo.get("cid:alice", "a1")?.payload, p.payload);
});

test("a 64-byte silo secret is what round-trips; a short one is refused", () => {
  const silo = new PersonalSilo(1_000_000, SECRET);
  const p = packet("b1", "cid:bob", "2026-12-02T00:00:00.000Z", { nested: { list: [1, "x"] }, plain: 42 });
  silo.keep(p);
  const back = silo.get("cid:bob", "b1");
  assert.deepEqual(back?.payload, p.payload);
  assert.equal(back?.state, "siloed");
  assert.equal(back?.payload.note, "tell-tale-b1");
  assert.equal(silo.list("cid:bob").length, 1);

  // A 32-byte (pre-512) secret is not enough: it is refused rather than silently weak.
  assert.throws(() => new PersonalSilo(1000, randomBytes(32)), /64 bytes \(512 bits\)/);
  assert.throws(() => new DropLog(3, randomBytes(16)), /64 bytes/);
  assert.throws(() => new Outbox(new SinkTransport(), 5, randomBytes(32)), /64 bytes/);
});

test("a legacy plaintext entry still reads, and a re-keep does not unseal it", () => {
  const silo = new PersonalSilo(1_000_000, SECRET);
  const p = packet("c1", "cid:carol", "2026-12-03T00:00:00.000Z");
  // The shape the silo held before encryption: the whole entry as plain JSON, and the entry slot of
  // the map is exactly that object, payload object included.
  const legacy = { ...p, state: "siloed" };
  const legacyDoc = JSON.stringify(legacy);
  assert.ok(!legacyDoc.includes(SEALED));
  raw(silo).set("cid:carol", new Map([["c1", { stored: legacy as unknown as Record<string, unknown>, bytes: Buffer.byteLength(legacyDoc) }]]));

  const read = silo.get("cid:carol", "c1");
  assert.deepEqual(read?.payload, p.payload, "a legacy entry opens without any decryption");
  assert.equal(silo.list("cid:carol")[0].id, "c1");

  // Re-keeping seals the payload, and the entry is still readable: no digest is invented for it.
  const again = silo.keep(read!);
  const sealed = silo.stored("cid:carol", "c1") as StoredPacket | undefined;
  assert.equal(sealed?.payloadDigest, undefined);
  assert.ok((sealed?.payload as string).startsWith(SEALED), "the payload is sealed on the next write");
  assert.deepEqual(silo.get("cid:carol", "c1")?.payload, again.payload);
});

test("a tampered entry throws", () => {
  const silo = new PersonalSilo(1_000_000, SECRET);
  silo.keep(packet("d1", "cid:dave", "2026-12-04T00:00:00.000Z"));
  const entry = raw(silo).get("cid:dave")!.get("d1")!;
  const bytes = Buffer.from(entry.stored.payload as string, "base64");
  bytes[bytes.length - 20] = bytes[bytes.length - 20]! ^ 0x01;
  entry.stored.payload = bytes.toString("base64");
  assert.throws(() => silo.get("cid:dave", "d1"), SiloEntryError);
  assert.throws(() => silo.list("cid:dave"), SiloEntryError);

  // Changing a fact outside the payload is caught by the digest bound into the payload.
  const other = new PersonalSilo(1_000_000, SECRET);
  other.keep(packet("d2", "cid:dave", "2026-12-04T00:00:00.000Z"));
  raw(other).get("cid:dave")!.get("d2")!.stored.quality = 0.123;
  assert.throws(() => other.get("cid:dave", "d2"), /does not open/);

  // Every other silo has its own secret and key, so it cannot read these entries either.
  const foreign = new PersonalSilo(1_000_000, randomBytes(64));
  raw(foreign).set("cid:dave", new Map([["d2", raw(other).get("cid:dave")!.get("d2")!]]));
  assert.throws(() => foreign.get("cid:dave", "d2"), SiloEntryError);
});

test("the byte cap counts the encrypted size and still trims oldest first", () => {
  const p = packet("e1", "cid:erin", "2026-12-01T00:00:00.000Z");
  const probe = new PersonalSilo(1_000_000, SECRET);
  probe.keep(p);
  const encBytes = probe.sizeOf("cid:erin", "e1")!;
  // The sealed payload alone is base64 of salt, two IVs, two tags and the document: well past four
  // thirds of the plaintext payload it hides.
  const sealedLength = (probe.stored("cid:erin", "e1")!.payload as string).length;
  const plainPayload = Buffer.byteLength(JSON.stringify(p.payload));
  assert.ok(encBytes > sealedLength, "the measured size counts the facts as well as the sealed payload");
  assert.ok(sealedLength >= Math.ceil((plainPayload * 4) / 3));

  const silo = new PersonalSilo(encBytes + Math.floor(encBytes / 4), SECRET);
  silo.keep(p);
  assert.equal(silo.usedBytes("cid:erin"), encBytes);
  assert.ok(silo.pressure("cid:erin") > 0);
  const second = packet("e2", "cid:erin", "2026-12-02T00:00:00.000Z");
  silo.keep(second);
  assert.equal(silo.count("cid:erin"), 1, "two encrypted entries do not fit and the oldest went");
  assert.equal(silo.get("cid:erin", "e2")?.id, "e2");
  assert.equal(silo.get("cid:erin", "e1"), undefined);
  assert.equal(silo.remove("cid:erin", "e2"), true);
  assert.equal(silo.count("cid:erin"), 0);

  // The plaintext size alone would have let both in; one entry larger than the cap is refused.
  assert.ok(encBytes * 2 > encBytes + Math.floor(encBytes / 4));
  const roomy = new PersonalSilo(Math.ceil(encBytes * 1.2), SECRET);
  roomy.keep(p);
  const room = new PersonalSilo(encBytes - 1, SECRET);
  assert.throws(() => room.keep(p), SiloFullError);
  assert.equal(room.count("cid:erin"), 0, "an oversized entry is not kept");
  // A re-keep of a packet already held keeps its slot even at the cap.
  assert.equal(roomy.keep({ ...p, quality: 0.5 }).id, "e1");
  assert.equal(roomy.count("cid:erin"), 1);
});

test("the outbox seals a queued payload and opens it for the transport", async () => {
  const transport = new SinkTransport();
  const outbox = new Outbox(transport);
  const p = packet("f1", "cid:fred");
  outbox.enqueue([p]);
  const queued = (outbox as unknown as { queue: HarvestPacket[] }).queue[0];
  assert.equal(typeof queued.payload, "string");
  assert.ok((queued.payload as unknown as string).startsWith(SEALED));
  assert.ok(!JSON.stringify(queued).includes("tell-tale-f1"));
  assert.deepEqual(await outbox.drain(), []);
  assert.equal(transport.packets.length, 1);
  assert.deepEqual(transport.packets[0].payload, p.payload);
});

test("a drop detail is sealed at rest", () => {
  const log = new DropLog(3, SECRET);
  log.record({ owner: "o", product: "veil", source: "location", reason: "quality", detail: "battery 3%" });
  const held = (log as unknown as { byOwner: Map<string, { detail: string }[]> }).byOwner.get("o")![0];
  assert.ok(held.detail.startsWith(SEALED));
  assert.ok(!JSON.stringify(held).includes("battery 3%"));
  assert.equal(log.list("o")[0].detail, "battery 3%");
  assert.equal(log.explain("o")?.detail, "battery 3%");
});
