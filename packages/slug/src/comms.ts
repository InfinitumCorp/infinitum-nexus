/**
 * Signed MAVLink v2, ROS 2-shaped messages, mesh health and loss-of-link.
 * Loss of link may hold, then return. It never starts a new route.
 * Heartbeats are status. They do not arm a payload.
 */
import { createHash } from "node:crypto";
import { MCAP_MAGIC } from "@infinitum/drone-backend";

export type LinkAction = "continue" | "hold" | "return";

/** Hold first, return later. No other action exists. */
export function lossOfLink(silentS: number, holdAfterS: number, returnAfterS: number): LinkAction {
  if (!(holdAfterS > 0) || !(returnAfterS > holdAfterS)) throw new Error("invalid link timers");
  if (!Number.isFinite(silentS) || silentS < 0) throw new Error("invalid link silence");
  if (silentS >= returnAfterS) return "return";
  if (silentS >= holdAfterS) return "hold";
  return "continue";
}

export interface MeshPeer {
  id: string;
  quality: number;
  ageS: number;
}

export function meshHealth(peers: readonly MeshPeer[], staleAfterS: number): { healthy: boolean; weakest: MeshPeer | null; degraded: MeshPeer[] } {
  if (!(staleAfterS > 0)) throw new Error("invalid mesh window");
  const degraded = peers.filter((peer) => peer.quality < 0.5 || peer.ageS > staleAfterS);
  const ranked = [...peers].sort((a, b) => a.quality - b.quality || b.ageS - a.ageS);
  return { healthy: degraded.length === 0 && peers.length > 0, weakest: ranked[0] ?? null, degraded };
}

function x25(bytes: Uint8Array, extra: number): number {
  let value = 0xffff;
  const add = (byte: number) => {
    let tmp = byte ^ (value & 0xff);
    tmp ^= (tmp << 4) & 0xff;
    value = ((value >>> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >>> 4)) & 0xffff;
  };
  for (const byte of bytes) add(byte);
  add(extra);
  return value;
}

export interface SignedHeartbeat {
  seq: number;
  systemId: number;
  componentId: number;
  secret: Uint8Array;
  linkId: number;
  /** 10-microsecond ticks, matching the MAVLink signing timestamp. */
  timestamp: bigint;
}

/**
 * HEARTBEAT (id 0, CRC extra 50) with the v2 signature flag set.
 * `base_mode` is left unarmed. MAV_TYPE is ground rover (10).
 * The signature covers the incompat flags through the CRC, then link id and timestamp.
 */
export function buildSignedHeartbeat(input: SignedHeartbeat): Uint8Array {
  if (input.secret.length !== 32) throw new Error("MAVLink signing key must be 32 bytes");
  if (input.systemId < 1 || input.systemId > 255 || input.componentId < 1 || input.componentId > 255) {
    throw new Error("MAVLink source ids must be nonzero");
  }
  const packet = new Uint8Array(10 + 9 + 2);
  packet[0] = 0xfd;
  packet[1] = 9;
  packet[2] = 0x01;
  packet[3] = 0;
  packet[4] = input.seq & 0xff;
  packet[5] = input.systemId;
  packet[6] = input.componentId;
  packet[14] = 10;
  packet[16] = 0;
  packet[17] = 4;
  packet[18] = 3;
  const sum = x25(packet.subarray(1, 19), 50);
  packet[19] = sum & 0xff;
  packet[20] = (sum >> 8) & 0xff;
  const tail = signatureTail(packet, input.secret, input.linkId, input.timestamp);
  const signed = new Uint8Array(packet.length + tail.length);
  signed.set(packet);
  signed.set(tail, packet.length);
  return signed;
}

function signatureTail(packet: Uint8Array, secret: Uint8Array, linkId: number, timestamp: bigint): Uint8Array {
  const tail = new Uint8Array(13);
  tail[0] = linkId & 0xff;
  let time = timestamp;
  for (let i = 0; i < 6; i++) {
    tail[1 + i] = Number(time & 0xffn);
    time >>= 8n;
  }
  const digest = createHash("sha256").update(secret).update(packet.subarray(2)).update(tail.subarray(0, 7)).digest();
  tail.set(digest.subarray(0, 6), 7);
  return tail;
}

export function verifySignedHeartbeat(frame: Uint8Array, secret: Uint8Array, lastTimestamp: bigint): { ok: true; systemId: number; timestamp: bigint } | { ok: false; reason: string } {
  if (secret.length !== 32) return { ok: false, reason: "MAVLink signing key must be 32 bytes" };
  if (frame.length !== 34 || frame[0] !== 0xfd) return { ok: false, reason: "not a signed heartbeat" };
  if ((frame[2]! & 0x01) === 0) return { ok: false, reason: "MAVLink frame is not signed" };
  const sum = x25(frame.subarray(1, 19), 50);
  if (frame[19] !== (sum & 0xff) || frame[20] !== ((sum >> 8) & 0xff)) return { ok: false, reason: "MAVLink CRC mismatch" };
  if (frame[18] !== 3) return { ok: false, reason: "invalid heartbeat protocol version" };
  let timestamp = 0n;
  for (let i = 5; i >= 0; i--) timestamp = (timestamp << 8n) | BigInt(frame[22 + i]!);
  if (timestamp <= lastTimestamp) return { ok: false, reason: "MAVLink signature timestamp is a replay" };
  const expected = signatureTail(frame.subarray(0, 21), secret, frame[21]!, timestamp);
  for (let i = 0; i < 13; i++) if (frame[21 + i] !== expected[i]) return { ok: false, reason: "MAVLink signature mismatch" };
  return { ok: true, systemId: frame[5]!, timestamp };
}

export class SignedLink {
  private last = -1n;
  private readonly secret: Uint8Array;

  constructor(secret: Uint8Array) {
    this.secret = secret;
  }

  accept(frame: Uint8Array): { systemId: number; timestamp: bigint } {
    const result = verifySignedHeartbeat(frame, this.secret, this.last);
    if (!result.ok) throw new Error(result.reason);
    this.last = result.timestamp;
    return { systemId: result.systemId, timestamp: result.timestamp };
  }
}

/** geometry_msgs/PoseStamped field names. No ROS runtime is linked. */
export interface PoseStamped {
  header: { stampNs: number; frameId: string };
  pose: {
    position: { x: number; y: number; z: number };
    orientation: { x: number; y: number; z: number; w: number };
  };
}

/** nav_msgs/Path field names. */
export interface RosPath {
  header: { stampNs: number; frameId: string };
  poses: PoseStamped[];
}

/** diagnostic_msgs/DiagnosticStatus field names. level 0 is OK. */
export interface DiagnosticStatus {
  level: 0 | 1 | 2 | 3;
  name: string;
  message: string;
  hardwareId: string;
  values: { key: string; value: string }[];
}

function finite(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new Error(`invalid ${name}`);
}

export function poseStamped(position: { x: number; y: number; z: number }, yaw: number, stampNs: number, frameId: string): PoseStamped {
  finite(position.x, "x");
  finite(position.y, "y");
  finite(position.z, "z");
  finite(yaw, "yaw");
  const half = yaw / 2;
  return {
    header: { stampNs, frameId },
    pose: {
      position: { ...position },
      orientation: { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) },
    },
  };
}

export function diagnostic(level: DiagnosticStatus["level"], name: string, message: string, hardwareId: string): DiagnosticStatus {
  return { level, name, message, hardwareId, values: [{ key: "engagement", value: "none" }] };
}

export interface NavMcapSample {
  covarianceJson: string;
  gainJson: string;
}

/** Uncompressed MCAP the shared reader can summarize. Magic and opcodes match that reader. */
export function writeStatusMcap(json: string, logTimeNs: bigint, topic = "slug/status", nav?: NavMcapSample): Uint8Array {
  const text = new TextEncoder();
  const stringField = (value: string) => {
    const body = text.encode(value);
    const out = new Uint8Array(4 + body.length);
    new DataView(out.buffer).setUint32(0, body.length, true);
    out.set(body, 4);
    return out;
  };
  const record = (opcode: number, data: Uint8Array) => {
    const out = new Uint8Array(9 + data.length);
    out[0] = opcode;
    new DataView(out.buffer).setBigUint64(1, BigInt(data.length), true);
    out.set(data, 9);
    return out;
  };
  const u16 = (value: number) => {
    const out = new Uint8Array(2);
    new DataView(out.buffer).setUint16(0, value, true);
    return out;
  };
  const u32 = (value: number) => {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, true);
    return out;
  };
  const u64 = (value: bigint) => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, value, true);
    return out;
  };
  const header = record(0x01, concatBytes([stringField(""), stringField("infinitum-slug")]));
  const schemaBody = text.encode('{"type":"object"}');
  const schema = record(0x03, concatBytes([u16(1), stringField("slug.Status"), stringField("jsonschema"), u32(schemaBody.length), schemaBody]));
  const topics = nav
    ? [
        { id: 1, topic, body: json },
        { id: 2, topic: "slug/nav/covariance", body: nav.covarianceJson },
        { id: 3, topic: "slug/nav/kalman_gain", body: nav.gainJson },
      ]
    : [{ id: 1, topic, body: json }];
  const channels = topics.map((item) => record(0x04, concatBytes([u16(item.id), u16(1), stringField(item.topic), stringField("json"), u32(0)])));
  const messages = topics.map((item, index) => {
    const payload = text.encode(item.body);
    return record(0x05, concatBytes([u16(item.id), u32(index), u64(logTimeNs), u64(logTimeNs), payload]));
  });
  const footer = record(0x02, new Uint8Array(20));
  return concatBytes([MCAP_MAGIC, header, schema, ...channels, ...messages, footer, MCAP_MAGIC]);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
