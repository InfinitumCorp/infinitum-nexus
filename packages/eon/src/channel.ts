/**
 * E(O)N secure channel.
 * Voice and text frames are sealed with AES-512: the two-layer AES-256-GCM
 * cascade of `@infinitum/if512`, keyed from the 64-byte directional pair key.
 * Both layers run under the same 96-bit frame-counter nonce (the cascade
 * derives its own second nonce from it), so a key never reuses a nonce, and
 * the receiver rejects any frame whose counter is not newer than the last one
 * it accepted (replay and reordering protection). The frame kind, link id and
 * counter are bound as AAD, are passed to both layers, and are never taken
 * from the ciphertext.
 *
 * The `sealed` field is versioned by a marker before the base64 body:
 *
 *   "v2:" base64(payload as below)   written now, AES-512 cascade
 *   (none) base64(ciphertext||tag)   read only, the old single AES-256-GCM
 *
 * The frame owns the nonce (the counter), so the cascade is driven directly
 * rather than through `sealBytes`, which picks its own iv. Payload a v2 body
 * follows the cascade exactly: iv(12) tag1(16) tag2(16) ct, layers inner k1
 * then outer k2.
 */
import { createCipheriv, createDecipheriv } from "node:crypto";
import { PAIR_KEY_BYTES, type PairingKeys } from "./pairing.ts";

export type FrameKind = "voice" | "text" | "control";

export interface EonFrame {
  linkId: string;
  kind: FrameKind;
  counter: number;
  /** Marker plus base64 ciphertext and both tags; see the header. */
  sealed: string;
}

const V2_PREFIX = "v2:";

const MAX_COUNTER = 2 ** 48;

const IV_BYTES = 12;
const TAG_BYTES = 16;
const LAYER_KEY_BYTES = PAIR_KEY_BYTES / 2;
/** First byte of a raw v1 frame is the first ciphertext byte, so this never collides. */
const MIN_V1_BYTES = TAG_BYTES + 1;

function nonce(counter: number): Buffer {
  const n = Buffer.alloc(12);
  n.writeUIntBE(counter, 6, 6);
  return n;
}

/** The layer-2 nonce: the same counter nonce with its top bit flipped. */
function secondNonce(n: Buffer): Buffer {
  const out = Buffer.from(n);
  out[0] = out[0]! ^ 0x80;
  return out;
}

function aad(linkId: string, kind: FrameKind, counter: number): Buffer {
  return Buffer.from(`${linkId}|${kind}|${counter}`, "utf8");
}

/** Split a 64-byte directional key into the two independent layer keys. */
function layerKeys(key: Buffer): { k1: Buffer; k2: Buffer } {
  if (!Buffer.isBuffer(key) || key.length !== PAIR_KEY_BYTES) {
    throw new Error(`channel needs ${PAIR_KEY_BYTES}-byte keys, got a ${key?.length ?? 0}-byte key`);
  }
  return { k1: key.subarray(0, LAYER_KEY_BYTES), k2: key.subarray(LAYER_KEY_BYTES) };
}

/** Seal under both layers: inner k1, then outer k2 under the flipped nonce. Body: iv tag1 tag2 ct. */
function sealV2(data: Buffer, key: Buffer, n1: Buffer, ad: Buffer): string {
  const { k1, k2 } = layerKeys(key);
  const first = createCipheriv("aes-256-gcm", k1, n1);
  first.setAAD(ad);
  const inner = Buffer.concat([first.update(data), first.final()]);
  const tag1 = first.getAuthTag();
  const second = createCipheriv("aes-256-gcm", k2, secondNonce(n1));
  second.setAAD(ad);
  const ct = Buffer.concat([second.update(inner), second.final()]);
  const tag2 = second.getAuthTag();
  return V2_PREFIX + Buffer.concat([n1, tag1, tag2, ct]).toString("base64");
}

/** Open a v2 body in reverse: outer k2 first, so an outer forgery never reaches the inner key. */
function openV2(body: Buffer, key: Buffer, ad: Buffer): Buffer {
  if (body.length < IV_BYTES + TAG_BYTES * 2) throw new Error("frame too short");
  const { k1, k2 } = layerKeys(key);
  const nin = body.subarray(0, IV_BYTES);
  const tag1 = body.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const tag2 = body.subarray(IV_BYTES + TAG_BYTES, IV_BYTES + TAG_BYTES * 2);
  const ct = body.subarray(IV_BYTES + TAG_BYTES * 2);
  const outer = createDecipheriv("aes-256-gcm", k2, secondNonce(nin));
  outer.setAAD(ad);
  outer.setAuthTag(tag2);
  const inner = Buffer.concat([outer.update(ct), outer.final()]);
  const first = createDecipheriv("aes-256-gcm", k1, nin);
  first.setAAD(ad);
  first.setAuthTag(tag1);
  return Buffer.concat([first.update(inner), first.final()]);
}

/** Sealing in the pre-change layout: one AES-256-GCM layer under the direction's first 32 bytes. */
function legacyLayerKey(key: Buffer): Buffer {
  // The *first* half: the second half of a key pair did not exist in v1 and
  // is the one a stale peer is sure not to hold.
  return key.subarray(0, LAYER_KEY_BYTES);
}

function sealV1(data: Buffer, key: Buffer, nin: Buffer, ad: Buffer): string {
  const cipher = createCipheriv("aes-256-gcm", legacyLayerKey(key), nin);
  cipher.setAAD(ad);
  const ct = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  return ct.toString("base64");
}

function openV1(buf: Buffer, key: Buffer, nin: Buffer, ad: Buffer): Buffer {
  if (buf.length < MIN_V1_BYTES) throw new Error("frame too short");
  const decipher = createDecipheriv("aes-256-gcm", legacyLayerKey(key), nin);
  decipher.setAAD(ad);
  decipher.setAuthTag(buf.subarray(buf.length - TAG_BYTES));
  return Buffer.concat([decipher.update(buf.subarray(0, buf.length - TAG_BYTES)), decipher.final()]);
}

export interface SecureChannelOptions {
  /** How `seal` writes frames. `v1` is for a receiver that has not been upgraded yet. Default `v2`. */
  version?: "v1" | "v2";
}

/**
 * Open one frame body for `key` under `linkId`, in whichever layout the
 * `sealed` marker names. A v1 body needs the first 32 bytes; a v2 body must be
 * a 64-byte cascade key.
 */
export function openFrameSealed(linkId: string, kind: FrameKind, counter: number, sealed: string, key: Buffer): Buffer {
  const nin = nonce(counter);
  const ad = aad(linkId, kind, counter);
  if (!sealed.startsWith(V2_PREFIX)) return openV1(Buffer.from(sealed, "base64"), key, nin, ad);
  return openV2(Buffer.from(sealed.slice(V2_PREFIX.length), "base64"), key, ad);
}

export class SecureChannel {
  private sendCounter = 0;
  private lastReceived = -1;
  private readonly keys: PairingKeys;
  private readonly version: "v1" | "v2";

  constructor(keys: PairingKeys, options: SecureChannelOptions = {}) {
    this.keys = keys;
    this.version = options.version ?? "v2";
  }

  seal(kind: FrameKind, payload: Uint8Array | string): EonFrame {
    if (this.sendCounter >= MAX_COUNTER) throw new Error("channel exhausted: re-pair to rotate keys");
    const counter = this.sendCounter++;
    const nin = nonce(counter);
    const ad = aad(this.keys.linkId, kind, counter);
    const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
    const sealed = this.version === "v1" ? sealV1(data, this.keys.sendKey, nin, ad) : sealV2(data, this.keys.sendKey, nin, ad);
    return { linkId: this.keys.linkId, kind, counter, sealed };
  }

  /**
   * Open a v2 or a pre-change (v1) frame. Both consume the counter the same
   * way, so the two formats cannot be replayed against each other.
   */
  open(frame: EonFrame): Buffer {
    if (frame.linkId !== this.keys.linkId) throw new Error("frame is for another link");
    if (!Number.isInteger(frame.counter) || frame.counter <= this.lastReceived) {
      throw new Error("replayed or out-of-order frame");
    }
    const pt = openFrameSealed(frame.linkId, frame.kind, frame.counter, frame.sealed, this.keys.receiveKey);
    this.lastReceived = frame.counter;
    return pt;
  }

  openText(frame: EonFrame): string {
    return this.open(frame).toString("utf8");
  }
}
