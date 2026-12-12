/**
 * Receive-only CCSDS space packet primary header.
 *
 * Apache-2.0. Field masks match NASA cFE
 * `modules/msg/fsw/src/cfe_msg_ccsdspri.c` at commit
 * 7a319cd2e18cf77dc6d854962935b2b0d2cc654a (cFS Draco, GSC-19,200-1):
 * version 0xE000 shifted 13, command type 0x1000, secondary header 0x0800,
 * APID 0x07FF, sequence flags 0xC000, sequence count 0x3FFF, and
 * total size = length field + 7. Command packets are rejected.
 * This decoder does not send a command and grants no control authority.
 */
export interface SpacePacket {
  version: number;
  type: "telemetry";
  secondaryHeader: boolean;
  apid: number;
  sequenceFlags: number;
  sequenceCount: number;
  /** Total packet length in bytes, including the 6-byte primary header. */
  packetBytes: number;
  payload: Uint8Array;
  controlAuthority: false;
  engagement: "none";
}

const SIZE_OFFSET = 7;
const VERSION_MASK = 0xE000;
const TYPE_MASK = 0x1000;
const SECONDARY_MASK = 0x0800;
const APID_MASK = 0x07FF;
const SEG_MASK = 0xC000;
const SEQ_MASK = 0x3FFF;
const MAX_PACKET = 4096;

function word(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!;
}

/** Decode one telemetry space packet. A command type bit is refused. */
export function decodeSpacePacket(bytes: Uint8Array): SpacePacket {
  if (!(bytes instanceof Uint8Array) || bytes.length < 6 || bytes.length > MAX_PACKET) throw new Error("CCSDS packet must be 6–4096 bytes");
  const stream = word(bytes, 0);
  if ((stream & TYPE_MASK) !== 0) throw new Error("CCSDS command packets are not accepted");
  const version = (stream & VERSION_MASK) >> 13;
  const sequence = word(bytes, 2);
  const lengthField = word(bytes, 4);
  const packetBytes = lengthField + SIZE_OFFSET;
  if (packetBytes < 6 || packetBytes > bytes.length || packetBytes > MAX_PACKET) throw new Error("CCSDS packet length does not match the buffer");
  return {
    version,
    type: "telemetry",
    secondaryHeader: (stream & SECONDARY_MASK) !== 0,
    apid: stream & APID_MASK,
    sequenceFlags: (sequence & SEG_MASK) >> 14,
    sequenceCount: sequence & SEQ_MASK,
    packetBytes,
    payload: bytes.subarray(6, packetBytes),
    controlAuthority: false,
    engagement: "none",
  };
}
