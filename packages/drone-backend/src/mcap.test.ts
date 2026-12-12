import assert from "node:assert/strict";
import test from "node:test";
import { encodeNavMcap, MCAP_MAGIC, summarizeMcap } from "./mcap.ts";

function stringField(text: string): Buffer {
  const body = Buffer.from(text, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length, 0);
  return Buffer.concat([length, body]);
}

function record(opcode: number, data: Buffer): Buffer {
  const head = Buffer.alloc(9);
  head[0] = opcode;
  head.writeUInt32LE(data.length, 1);
  head.writeUInt32LE(0, 5);
  return Buffer.concat([head, data]);
}

test("an uncompressed MCAP lists the lidar channel and does not grant control", () => {
  const header = record(0x01, Buffer.concat([stringField(""), stringField("infinitum-test")]));
  const channelBody = Buffer.alloc(4);
  channelBody.writeUInt16LE(7, 0);
  channelBody.writeUInt16LE(1, 2);
  const metadataLength = Buffer.alloc(4);
  const channel = record(0x04, Buffer.concat([
    channelBody,
    stringField("/daemon/lidar"),
    stringField("protobuf"),
    metadataLength,
  ]));
  const messageBody = Buffer.alloc(2 + 4 + 8 + 8 + 3);
  messageBody.writeUInt16LE(7, 0);
  messageBody.writeUInt32LE(1, 2);
  const message = record(0x05, messageBody);
  const bytes = Buffer.concat([MCAP_MAGIC, header, channel, message, MCAP_MAGIC]);
  const summary = summarizeMcap(bytes);
  assert.equal(summary.library, "infinitum-test");
  assert.equal(summary.channels[0]?.topic, "/daemon/lidar");
  assert.equal(summary.channels[0]?.id, 7);
  assert.equal(summary.messageCount, 1);
  assert.equal(summary.chunkCount, 0);
  assert.equal(summary.decompressed, false);
  assert.equal(summary.controlAuthority, false);
  assert.equal(summary.engagement, "none");
  assert.throws(() => summarizeMcap(Uint8Array.from([1, 2, 3])), /magic|16 bytes/);
});

test("navigation MCAP carries covariance and Kalman gain channels", () => {
  const bytes = encodeNavMcap([{
    vehicle: "unit-1",
    pose: { x: 1, y: 2, z: 3 },
    nav: {
      sigma95M: 4.5,
      navState: "nominal",
      gnssDenied: true,
      positionCovariance: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      ellipse95: { majorM: 4.5, minorM: 4, angleRad: 0 },
      kalmanGain: [[0.2], [0.1], [0], [0.4], [0.3], [0]],
    },
  }]);
  const summary = summarizeMcap(bytes);
  assert.deepEqual(summary.channels.map((channel) => channel.topic), ["/nav/pose", "/nav/covariance", "/nav/kalman_gain"]);
  assert.equal(summary.messageCount, 3);
  assert.equal(summary.controlAuthority, false);
  assert.equal(summary.engagement, "none");
  const text = Buffer.from(bytes).toString("utf8");
  assert.ok(text.includes("\"kalman_gain\"") || text.includes("/nav/kalman_gain"));
  assert.ok(text.includes("positionCovariance"));
});
