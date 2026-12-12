import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeTelemetry, summarizeMcap } from "@infinitum/drone-backend";
import {
  buildSignedHeartbeat,
  diagnostic,
  lossOfLink,
  meshHealth,
  poseStamped,
  SignedLink,
  writeStatusMcap,
} from "./comms.ts";

const secret = createHash("sha256").update("slug-test-key").digest();

test("loss of link holds, then returns, and never does anything else", () => {
  assert.equal(lossOfLink(0, 5, 15), "continue");
  assert.equal(lossOfLink(5, 5, 15), "hold");
  assert.equal(lossOfLink(15, 5, 15), "return");
  assert.deepEqual(["continue", "hold", "return"].includes(lossOfLink(100, 5, 15)), true);
});

test("mesh health names the weakest peer", () => {
  const health = meshHealth([
    { id: "a", quality: 0.9, ageS: 1 },
    { id: "b", quality: 0.2, ageS: 1 },
  ], 10);
  assert.equal(health.healthy, false);
  assert.equal(health.weakest?.id, "b");
});

test("signed heartbeats verify, and replays, tampering and unsigned frames do not", () => {
  const link = new SignedLink(secret);
  const first = buildSignedHeartbeat({ seq: 1, systemId: 1, componentId: 1, secret, linkId: 1, timestamp: 10n });
  assert.equal(link.accept(first).systemId, 1);
  assert.throws(() => link.accept(first), /replay/);
  const tampered = new Uint8Array(buildSignedHeartbeat({ seq: 2, systemId: 1, componentId: 1, secret, linkId: 1, timestamp: 11n }));
  tampered[10] ^= 0xff;
  assert.throws(() => link.accept(tampered), /CRC|signature/);
  const unsigned = new Uint8Array(buildSignedHeartbeat({ seq: 3, systemId: 1, componentId: 1, secret, linkId: 1, timestamp: 12n }));
  unsigned[2] = 0;
  assert.equal(link.accept.length, 1);
  assert.throws(() => new SignedLink(secret).accept(unsigned), /not signed/);
  assert.throws(() => decodeTelemetry(first), /incompat|signature/i);
  const pose = poseStamped({ x: 1, y: 2, z: 0 }, 0, 1, "map");
  assert.equal(pose.header.frameId, "map");
  assert.equal(diagnostic(0, "slug", "nominal", "SLUG-001").values[0]!.value, "none");
});

test("status MCAP is readable by the shared summarizer", () => {
  const bytes = writeStatusMcap(JSON.stringify({ engagement: "none" }), 1_000n);
  const summary = summarizeMcap(bytes);
  assert.equal(summary.library, "infinitum-slug");
  assert.equal(summary.channels[0]?.topic, "slug/status");
  assert.equal(summary.messageCount, 1);
  assert.equal(summary.engagement, "none");
  assert.equal(summary.controlAuthority, false);
});
