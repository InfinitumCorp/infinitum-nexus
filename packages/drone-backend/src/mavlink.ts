/** Receive-only subset of the published MAVLink wire protocol; no vehicle commands.
 * Independent implementation, not copied/generated from an upstream codebase.
 * CRC detects corruption, NOT sender authenticity. A v2 signature flag is accepted
 * only when the caller supplies the 32-byte archive key and the trailer matches.
 * That check is the first-party SLUG heartbeat trailer (SHA-256, 6-byte tag).
 * It is not a device enrollment and it does not arm a vehicle.
 */
import { createHash } from "node:crypto";

export interface Observation {
  kind: "heartbeat" | "systemStatus" | "globalPosition";
  systemId: number;
  componentId: number;
  sequence: number;
  data: Record<string, number | string | boolean | null>;
  /** Set when this frame's signature trailer matched the supplied archive key. */
  signatureVerified?: true;
}

export interface DecodeOptions {
  /** 32-byte key. Required before a signed v2 frame is treated as intact. */
  signingKey?: Uint8Array;
}
const definitions: Record<number, { extra: number; min: number; max: number }> = {
  0: { extra: 50, min: 9, max: 9 },
  1: { extra: 124, min: 31, max: 43 },
  33: { extra: 104, min: 28, max: 28 },
};
function checksum(bytes: Uint8Array, extra: number) {
  let value = 0xffff;
  const add = (byte: number) => {
    let tmp = byte ^ (value & 255); tmp ^= (tmp << 4) & 255;
    value = ((value >>> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >>> 4)) & 65535;
  };
  for (const byte of bytes) add(byte);
  add(extra); return value;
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

/** Append the 13-byte archive trailer. The frame must already set incompat bit 0x01 and no other incompat bit. */
export function signMavlinkFrame(frame: Uint8Array, secret: Uint8Array, linkId: number, timestamp: bigint): Uint8Array {
  if (secret.length !== 32) throw new Error("MAVLink signing key must be 32 bytes");
  if (frame[0] !== 0xfd || frame[2] !== 0x01) throw new Error("MAVLink frame is not marked signed");
  const signed = new Uint8Array(frame.length + 13);
  signed.set(frame);
  signed.set(signatureTail(frame, secret, linkId, timestamp), frame.length);
  return signed;
}

export function decodeTelemetry(bytes: Uint8Array, options: DecodeOptions = {}): Observation[] {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 32768) throw new Error("Telemetry datagram must be 1–32768 bytes");
  const signingKey = options.signingKey;
  if (signingKey && signingKey.length !== 32) throw new Error("MAVLink signing key must be 32 bytes");
  const frames: Observation[] = [];
  const lastSigned = new Map<number, bigint>();
  for (let offset = 0; offset < bytes.length;) {
    if (frames.length >= 64) throw new Error("At most 64 frames per datagram");
    const magic = bytes[offset]; const v2 = magic === 0xfd;
    if (magic !== 0xfe && !v2) throw new Error("Invalid MAVLink marker");
    const header = v2 ? 10 : 6;
    if (bytes.length - offset < header + 2) throw new Error("Incomplete MAVLink frame");
    const incompat = v2 ? bytes[offset + 2]! : 0;
    let signatureBytes = 0;
    if (v2 && incompat !== 0) {
      if (incompat !== 0x01 || !signingKey) throw new Error("Unsupported MAVLink incompatibility flags (including signatures)");
      signatureBytes = 13;
    }
    const length = bytes[offset + 1]!;
    const total = header + length + 2 + signatureBytes;
    if (bytes.length - offset < total) throw new Error("Incomplete MAVLink payload");
    const messageId = v2 ? bytes[offset + 7]! | bytes[offset + 8]! << 8 | bytes[offset + 9]! << 16 : bytes[offset + 5]!;
    const definition = definitions[messageId];
    if (!definition) throw new Error("Unsupported MAVLink message");
    if (length > definition.max || (v2 ? length < 1 : length !== definition.min)) throw new Error("Invalid MAVLink payload length");
    const check = offset + header + length;
    if (checksum(bytes.subarray(offset + 1, check), definition.extra) !== (bytes[check]! | bytes[check + 1]! << 8)) throw new Error("MAVLink CRC mismatch");
    let signatureVerified: true | undefined;
    if (signatureBytes) {
      if (bytes.length - offset < total) throw new Error("Incomplete MAVLink frame");
      let timestamp = 0n;
      for (let i = 5; i >= 0; i--) timestamp = (timestamp << 8n) | BigInt(bytes[check + 3 + i]!);
      const systemForReplay = bytes[offset + 5]!;
      const previous = lastSigned.get(systemForReplay) ?? -1n;
      if (timestamp <= previous) throw new Error("MAVLink signature timestamp is a replay");
      const expected = signatureTail(bytes.subarray(offset, check + 2), signingKey!, bytes[check + 2]!, timestamp);
      for (let i = 0; i < 13; i++) if (bytes[check + 2 + i] !== expected[i]) throw new Error("MAVLink signature mismatch");
      lastSigned.set(systemForReplay, timestamp);
      signatureVerified = true;
    }
    const sequence = bytes[offset + (v2 ? 4 : 2)]!;
    const systemId = bytes[offset + (v2 ? 5 : 3)]!;
    const componentId = bytes[offset + (v2 ? 6 : 4)]!;
    if (!systemId || !componentId) throw new Error("MAVLink source ids must be nonzero");
    const payload = new Uint8Array(definition.max); payload.set(bytes.subarray(offset + header, check));
    const p = new DataView(payload.buffer);
    let kind: Observation["kind"]; let data: Observation["data"];
    if (messageId === 0) {
      if (p.getUint8(8) !== 3) throw new Error("Invalid heartbeat protocol version");
      kind = "heartbeat";
      const autopilot = p.getUint8(5);
      const stack = autopilot === 12 ? "px4" : autopilot === 3 ? "ardupilot" : "other";
      data = { customMode: p.getUint32(0, true), vehicleType: p.getUint8(4), autopilot, stack, baseMode: p.getUint8(6), systemStatus: p.getUint8(7), armed: !!(p.getUint8(6) & 128) };
    } else if (messageId === 1) {
      kind = "systemStatus";
      const voltage = p.getUint16(14, true), current = p.getInt16(16, true), battery = p.getInt8(30);
      if (battery < -1 || battery > 100) throw new Error("Invalid battery percentage");
      data = { voltageV: voltage === 65535 ? null : voltage / 1000, currentA: current === -1 ? null : current / 100, batteryPct: battery === -1 ? null : battery };
    } else {
      kind = "globalPosition";
      const lat = p.getInt32(4, true) / 1e7, lon = p.getInt32(8, true) / 1e7, heading = p.getUint16(26, true);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (heading !== 65535 && heading > 35999)) throw new Error("Invalid position or heading");
      data = { bootMs: p.getUint32(0, true), latDeg: lat, lonDeg: lon, altitudeMslM: p.getInt32(12, true) / 1000, relativeAltitudeM: p.getInt32(16, true) / 1000, northMs: p.getInt16(20, true) / 100, eastMs: p.getInt16(22, true) / 100, downMs: p.getInt16(24, true) / 100, headingDeg: heading === 65535 ? null : heading / 100 };
    }
    frames.push({ kind, sequence, systemId, componentId, data, ...(signatureVerified ? { signatureVerified } : {}) }); offset += total;
  }
  return frames;
}
