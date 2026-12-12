/**
 * Uncompressed MCAP summary.
 *
 * Apache-2.0. Record opcodes, the file magic, and the little-endian record
 * framing follow Anduril `mcap-rs` `src/lib.rs` and `src/records.rs` at
 * commit b4b7de7c18bbaf3e9df3c2a4fdc2aff3a9789734 (`LICENSE.md`). Chunks are
 * counted and not decompressed. This reader does not write a file, open a
 * socket, or grant control authority.
 *
 * The MCAP specification itself is published by Foxglove; this port follows
 * the Anduril reader's layout rather than vendoring the Rust crate.
 */
export const MCAP_MAGIC = Uint8Array.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);

const HEADER = 0x01;
const SCHEMA = 0x03;
const CHANNEL = 0x04;
const MESSAGE = 0x05;
const CHUNK = 0x06;
const MAX_BYTES = 1_048_576;
const MAX_RECORDS = 10_000;

export interface McapChannel {
  id: number;
  schemaId: number;
  topic: string;
  messageEncoding: string;
}

export interface McapSummary {
  profile: string;
  library: string;
  channels: McapChannel[];
  messageCount: number;
  chunkCount: number;
  /** Chunks are not inflated. Messages inside them are not counted. */
  decompressed: false;
  controlAuthority: false;
  engagement: "none";
}

function startsWithMagic(bytes: Uint8Array, offset: number): boolean {
  if (offset + MCAP_MAGIC.length > bytes.length) return false;
  return MCAP_MAGIC.every((byte, index) => bytes[offset + index] === byte);
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function readU64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  if (hi !== 0) throw new Error("MCAP record is too large");
  return lo;
}

function readString(view: DataView, bytes: Uint8Array, offset: number, end: number): { value: string; next: number } {
  if (offset + 4 > end) throw new Error("Truncated MCAP string");
  const length = readU32(view, offset);
  const start = offset + 4;
  if (length > end - start) throw new Error("MCAP string exceeds its record");
  return { value: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, start + length)), next: start + length };
}

/** List header, channels, and top-level messages. Compressed chunks are not opened. */
export function summarizeMcap(bytes: Uint8Array): McapSummary {
  if (!(bytes instanceof Uint8Array) || bytes.length < MCAP_MAGIC.length * 2 || bytes.length > MAX_BYTES) {
    throw new Error("MCAP payload must be between 16 bytes and 1 MiB");
  }
  if (!startsWithMagic(bytes, 0)) throw new Error("MCAP magic is missing");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = MCAP_MAGIC.length;
  let profile = "";
  let library = "";
  const channels: McapChannel[] = [];
  let messageCount = 0;
  let chunkCount = 0;
  let records = 0;
  while (offset + 9 <= bytes.length) {
    if (startsWithMagic(bytes, offset)) break;
    if (records++ >= MAX_RECORDS) throw new Error("MCAP record cap exceeded");
    const opcode = bytes[offset]!;
    const length = readU64(view, offset + 1);
    const dataStart = offset + 9;
    if (length > bytes.length - dataStart) throw new Error("MCAP record length exceeds the buffer");
    const dataEnd = dataStart + length;
    if (opcode === HEADER) {
      const profileField = readString(view, bytes, dataStart, dataEnd);
      const libraryField = readString(view, bytes, profileField.next, dataEnd);
      profile = profileField.value;
      library = libraryField.value;
    } else if (opcode === CHANNEL) {
      if (length < 4) throw new Error("Truncated MCAP channel");
      const id = view.getUint16(dataStart, true);
      const schemaId = view.getUint16(dataStart + 2, true);
      const topic = readString(view, bytes, dataStart + 4, dataEnd);
      const encoding = readString(view, bytes, topic.next, dataEnd);
      channels.push({ id, schemaId, topic: topic.value, messageEncoding: encoding.value });
    } else if (opcode === MESSAGE) {
      messageCount += 1;
    } else if (opcode === CHUNK) {
      chunkCount += 1;
    } else if (opcode === SCHEMA) {
      // Schema bytes are not interpreted.
    }
    offset = dataEnd;
  }
  return {
    profile,
    library,
    channels,
    messageCount,
    chunkCount,
    decompressed: false,
    controlAuthority: false,
    engagement: "none",
  };
}

export interface NavMcapSample {
  vehicle: string;
  pose: { x: number; y: number; z: number };
  nav: {
    sigma95M: number;
    navState: "nominal" | "degraded";
    gnssDenied: boolean;
    positionCovariance: number[][];
    ellipse95: { majorM: number; minorM: number; angleRad: number };
    kalmanGain: number[][] | null;
  };
}

/**
 * Uncompressed MCAP with pose, position-covariance, and Kalman-gain channels.
 * Record opcodes and magic match the reader above. This does not grant control.
 */
export function encodeNavMcap(samples: readonly NavMcapSample[], logTimeNs = 0n): Uint8Array {
  if (!samples.length || samples.length > 64) throw new Error("MCAP navigation sample count is out of range");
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
    new DataView(out.buffer).setUint32(1, data.length, true);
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
  const concat = (parts: Uint8Array[]) => {
    const size = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  };
  const channels = [
    { id: 1, topic: "/nav/pose" },
    { id: 2, topic: "/nav/covariance" },
    { id: 3, topic: "/nav/kalman_gain" },
  ];
  const header = record(0x01, concat([stringField(""), stringField("infinitum-drone-backend")]));
  const channelRecords = channels.map((channel) => record(0x04, concat([
    u16(channel.id), u16(0), stringField(channel.topic), stringField("json"), u32(0),
  ])));
  const messages: Uint8Array[] = [];
  samples.forEach((sample, index) => {
    const bodies = [
      JSON.stringify({
        vehicle: sample.vehicle,
        position: sample.pose,
        sigma95M: sample.nav.sigma95M,
        navState: sample.nav.navState,
        gnssDenied: sample.nav.gnssDenied,
        engagement: "none",
        controlAuthority: false,
      }),
      JSON.stringify({
        vehicle: sample.vehicle,
        positionCovariance: sample.nav.positionCovariance,
        ellipse95: sample.nav.ellipse95,
        sigma95M: sample.nav.sigma95M,
      }),
      JSON.stringify({
        vehicle: sample.vehicle,
        gain: sample.nav.kalmanGain,
        navState: sample.nav.navState,
      }),
    ];
    bodies.forEach((body, channel) => {
      const payload = text.encode(body);
      messages.push(record(0x05, concat([u16(channel + 1), u32(index), u64(logTimeNs), u64(logTimeNs), payload])));
    });
  });
  return concat([MCAP_MAGIC, header, ...channelRecords, ...messages, MCAP_MAGIC]);
}
