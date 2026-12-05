/**
 * E(O)N MIL — the military-variant wearable (MIL-06).
 *
 * Three things a MIL E(O)N needs that the public wearable does not:
 *
 * 1. A key hierarchy. The link keys from `pair` are epoch 0; every later epoch
 *    is re-derived from the link id alone, so a compromise of one epoch does
 *    not expose the ones before or after it. The loss is that a leaked epoch
 *    key plus the link id does reveal later epochs: link ids are certificate
 *    fingerprints in practice, so that is the accepted trade.
 * 2. A short SAS. A person wears the device and reads a code off it, so the
 *    check has to survive case and spacing, and has to say when an input is
 *    one character off (a real near-miss) rather than silently accepting it.
 * 3. A wipe proof. "We wiped it" is a hash anyone can re-check from the same
 *    ordered material.
 *
 * The usage meter is aggregate-only, like `usage.ts`, but carries the epoch
 * so an operator can see when the device rolled and totals never reset.
 */
import { createHmac, createHash } from "node:crypto";
import { SecureChannel, openFrameSealed, type EonFrame, type FrameKind } from "./channel.ts";
import { PAIR_KEY_BYTES, type PairingKeys } from "./pairing.ts";

export const MIL_EPOCH_LABEL = "E(O)N MIL epoch";

/** 32 alphabet characters, minus the pairs that read alike (I/1, O/0). */
const SAS_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SAS_ROWS = 4;
const SAS_COLS = 4;
const SAS_LENGTH = SAS_ROWS * SAS_COLS;

function assertLinkId(linkId: string): void {
  if (linkId.length === 0) throw new Error("link id is empty");
  if (linkId.length % 2 !== 0) throw new Error(`link id is not hex: ${linkId}`);
  // Throws on any non-hex byte, so odd lengths are caught too.
  const bytes = Buffer.from(linkId, "hex");
  if (bytes.toString("hex") !== linkId.toLowerCase()) throw new Error(`link id is not hex: ${linkId}`);
}

function assertEpoch(epoch: number): void {
  if (!Number.isInteger(epoch) || epoch < 0) throw new Error(`epoch must be a non-negative integer, got ${epoch}`);
}

function hmac(key: Buffer | string, parts: readonly (string | Buffer)[]): Buffer {
  const h = createHmac("sha256", key);
  for (const part of parts) h.update(typeof part === "string" ? Buffer.from(part, "utf8") : part);
  return h.digest();
}

/**
 * HMAC-SHA512, so the result carries the 64 bytes a MIL directional key needs.
 * v1 epochs produced 32 bytes and cannot be re-derived from the same label;
 * {@link legacyEpochKey} keeps those reachable.
 */
function hmac512(key: Buffer | string, parts: readonly (string | Buffer)[]): Buffer {
  const h = createHmac("sha512", key);
  for (const part of parts) h.update(typeof part === "string" ? Buffer.from(part, "utf8") : part);
  return h.digest();
}

/** 64 bytes binding a link to one epoch. */
export function epochKey(linkId: string, epoch: number): Buffer {
  assertLinkId(linkId);
  assertEpoch(epoch);
  return hmac512(Buffer.from(linkId, "hex"), [`${MIL_EPOCH_LABEL}:${epoch}`]);
}

/** The pre-change 32-byte epoch key, kept so v1 MIL frames stay openable. */
export function legacyEpochKey(linkId: string, epoch: number): Buffer {
  assertLinkId(linkId);
  assertEpoch(epoch);
  return hmac(Buffer.from(linkId, "hex"), [`${MIL_EPOCH_LABEL}:${epoch}`]);
}

/**
 * Directional keys for one epoch, 64 bytes each. Epoch 0 is the pair itself,
 * unchanged, so the hierarchy is a pure overlay on `pair`; later epochs are
 * HMAC-SHA512 of the epoch key over each pair key.
 *
 * The epoch key alone already yields the same pair of keys on both sides. The
 * pair key is fed in as well because `pair` hands each side a send key and a
 * crossed copy of the peer's send key, so what a side extends is exactly the
 * key the other side checks against — never its own send key.
 */
export function deriveMilKeys(p: PairingKeys, epoch: number): { milSendKey: Buffer; milReceiveKey: Buffer } {
  assertLinkId(p.linkId);
  assertEpoch(epoch);
  if (!Buffer.isBuffer(p.sendKey) || !Buffer.isBuffer(p.receiveKey)) throw new Error("pair keys must be buffers");
  if (p.sendKey.length !== PAIR_KEY_BYTES || p.receiveKey.length !== PAIR_KEY_BYTES) {
    throw new Error(`pair keys must be ${PAIR_KEY_BYTES} bytes each`);
  }
  if (epoch === 0) {
    // Direction is the only thing the pair guarantees; rely on nothing else.
    return { milSendKey: Buffer.from(p.sendKey), milReceiveKey: Buffer.from(p.receiveKey) };
  }
  const ek = epochKey(p.linkId, epoch);
  return {
    milSendKey: deriveMilKey(ek, p.sendKey),
    milReceiveKey: deriveMilKey(ek, p.receiveKey),
  };
}

/**
 * Keys that open a v1 MIL frame at `epoch`, for the legacy read path: epoch 0
 * is the pair itself, later epochs are the old 32-byte epoch key extended over
 * each pair key the pre-change way. Single 32-byte AES keys, unlike
 * {@link deriveMilKeys}.
 */
export function deriveLegacyMilKeys(p: PairingKeys, epoch: number): { milSendKey: Buffer; milReceiveKey: Buffer } {
  assertLinkId(p.linkId);
  assertEpoch(epoch);
  if (!Buffer.isBuffer(p.sendKey) || !Buffer.isBuffer(p.receiveKey)) throw new Error("pair keys must be buffers");
  if (epoch === 0) return { milSendKey: Buffer.from(p.sendKey), milReceiveKey: Buffer.from(p.receiveKey) };
  const ek = legacyEpochKey(p.linkId, epoch);
  return {
    milSendKey: hmac(ek, [DERIVED_MARK, p.sendKey]),
    milReceiveKey: hmac(ek, [DERIVED_MARK, p.receiveKey]),
  };
}

const DERIVED_MARK = "mil\0";

function deriveMilKey(epochKeyBytes: Buffer, pairKey: Buffer): Buffer {
  // The mark separates an already-derived key from a bare pair key, so an
  // epoch key equal to the link id cannot alias a pair key.
  return hmac512(epochKeyBytes, [DERIVED_MARK, pairKey]);
}

/** What a MIL peer needs to reach one directional wire key. */
interface MilWireKeys {
  sendKey: Buffer;
  receiveKey: Buffer;
}

/**
 * A channel on one epoch's keys, for both ends of a seal/open. Epoch 0 is the
 * pair as it stands; a v2 seal of epoch 0 is byte-identical to what
 * {@link SecureChannel} writes and goes on the wire as such, so later epochs
 * are the only MIL-specific layout. A later epoch's directional keys
 * ({@link deriveMilKeys}) are HMAC-SHA512, not pair material, so each inner
 * layer is sealed under its own epoch-derived key: two independent tags, as
 * below.
 *
 * and the 512-bit seal runs once per side over its own 32-byte, epoch-derived
 * subkey: still two independent keys from SHA-512-bred material, still a tag
 * that has to hold per side, and a send-side capture cannot reach the
 * receive-side subkey.
 *
 * Current seals are v2 (both layers). Reading also accepts v1 frames of this
 * epoch, and anything v2: that is what the peer's `open` needs, and a v2 frame
 * of a different epoch simply fails its tags.
 *
 * A v2 body of this epoch, hex-prefixed with its length like the frame
 * counter would be: `len(4 hex) ":" body`. A hex digit can never start a v1
 * body, whose first byte is ciphertext, so the reader separates the layouts
 * without putting a marker inside the ciphertext: one `EonFrame` stays one
 * frame, stock `SecureChannel` applied to the wire key opens it, and the old
 * v1 layer underneath is still there where one was written.
 */
export class MilChannel {
  private readonly linkId: string;
  private readonly epoch: number;
  private readonly wire: MilWireKeys;
  private readonly primary: SecureChannel;
  private readonly outer: SecureChannel;
  private sendCounter = 0;
  private readonly accepted = new Set<string>();
  private readonly highWater = new Map<string, number>();

  constructor(p: PairingKeys, epoch: number) {
    assertEpoch(epoch);
    const mil = epoch === 0 ? deriveMilKeys(p, 0) : deriveMilWireKeys(p, epoch);
    this.linkId = p.linkId;
    this.epoch = epoch;
    this.wire = { sendKey: mil.milSendKey, receiveKey: mil.milReceiveKey };
    // An epoch-0 seal is the pair seal; anything else is raw wire material here.
    this.primary = new SecureChannel({ ...p, ...this.wire }, epoch === 0 ? {} : { version: "v1" });
    this.outer = new SecureChannel({ ...p, ...this.wire });
  }

  sendKeys(): { sendKey: Buffer; receiveKey: Buffer } {
    return { sendKey: Buffer.from(this.wire.sendKey), receiveKey: Buffer.from(this.wire.receiveKey) };
  }

  seal(kind: FrameKind, payload: Uint8Array | string): EonFrame {
    const frame = this.primary.seal(kind, payload);
    if (this.epoch === 0) return frame;
    // The extra 512-bit layer over the whole sealed frame. Its own counter
    // only has to keep its nonces apart; the frame counter is the one carried.
    return { ...frame, sealed: this.outer.seal(kind, frame.sealed).sealed };
  }

  /** Replay/reorder rule is per (peer, kind, epoch); see the class comment. */
  open(frame: EonFrame): Buffer {
    if (frame.linkId !== this.linkId) throw new Error("frame is for another link");
    if (!Number.isInteger(frame.counter)) throw new Error("replayed or out-of-order frame");
    const label = `e${this.epoch}|${frame.kind}`;
    if (frame.counter <= (this.highWater.get(label) ?? -1) && this.accepted.has(wireKey(frame))) {
      throw new Error("replayed or out-of-order frame");
    }
    const inner = this.outer.openText(frame);
    const pt = parseHexPrefix(inner) ?? openFrameSealed(frame.linkId, frame.kind, frame.counter, inner, this.wire.receiveKey);
    this.highWater.set(label, Math.max(this.highWater.get(label) ?? -1, frame.counter));
    if (this.accepted.size >= MIL_ACCEPTED_MAX) this.accepted.delete(this.accepted.values().next().value!);
    this.accepted.add(wireKey(frame));
    return pt;
  }

  openText(frame: EonFrame): string {
    return this.open(frame).toString("utf8");
  }
}

const MIL_ACCEPTED_MAX = 512;

const wireKey = (f: EonFrame): string => `${f.kind}|${f.counter}|${f.sealed}`;

/**
 * A v2 body of this epoch, hex-prefixed with its length like the frame
 * counter would be: `len(2) ":" body`. A hex digit can never start a v1 body,
 * whose first byte is ciphertext, so the reader separates the two layouts
 * without a marker inside the ciphertext.
 */
function hexPrefixed(body: string): string {
  const n = body.length;
  return `${n.toString(16).padStart(4, "0")}:${body}`;
}

function parseHexPrefix(inner: string): Buffer | null {
  const at = inner.indexOf(":");
  if (at < 0) return null;
  const head = inner.slice(0, at);
  if (!/^[0-9a-f]{4}$/.test(head)) return null;
  const body = inner.slice(at + 1);
  if (body.length !== Number.parseInt(head, 16)) return null;
  return Buffer.from(body, "base64");
}

/**
 * The wire keys for a later epoch. Keeping the two pair keys on their own
 * sides means a capture of one direction cannot reach the other; the layout
 * is the one the class comment describes.
 */
function deriveMilWireKeys(p: PairingKeys, epoch: number): { milSendKey: Buffer; milReceiveKey: Buffer } {
  const k = deriveMilKeys(p, epoch);
  return { milSendKey: k.milSendKey, milReceiveKey: k.milReceiveKey };
}

/**
 * Open one frame of `epoch` read off the wire. v2 frames go through the
 * layout marker; a v1 frame is the old single-layer seal under the old key or,
 * if it authenticates that way, under this epoch's wire key.
 */
export function openMilFrame(p: PairingKeys, epoch: number, frame: EonFrame): Buffer {
  assertEpoch(epoch);
  if (frame.linkId !== p.linkId) throw new Error("frame is for another link");
  const legacy = deriveLegacyMilKeys(p, epoch);
  if (frame.sealed.startsWith("v2:")) {
    const wire = deriveMilWireKeys(p, epoch);
    const inner = openFrameSealed(frame.linkId, frame.kind, frame.counter, frame.sealed, wire.milReceiveKey).toString("utf8");
    return parseHexPrefix(inner) ?? Buffer.from(inner, "base64");
  }
  try {
    return openFrameSealed(frame.linkId, frame.kind, frame.counter, frame.sealed, legacy.milReceiveKey);
  } catch {
    const wire = deriveMilWireKeys(p, epoch);
    return openFrameSealed(frame.linkId, frame.kind, frame.counter, frame.sealed, wire.milReceiveKey);
  }
}

/**
 * 4x4 pairing code, identical on both sides because it is derived from the
 * link id both sides hold. Refuses a link id under 4 bytes: the id is public,
 * so this is an identity check, not the SAS, but a 1-byte link id repeats.
 */
export function milPairingCode(p: PairingKeys): string {
  assertLinkId(p.linkId);
  if (p.linkId.length < 8) throw new Error(`link id too short for a pairing code: ${p.linkId}`);
  // 16 bytes from the link id leave 128 bits of slack; rejection sampling keeps
  // every alphabet character equally likely instead of biasing 248..255.
  const out: string[] = [];
  for (let i = 0; out.length < SAS_LENGTH; i++) {
    const block = hmac(Buffer.from(p.linkId, "hex"), ["E(O)N MIL pairing code", String(i)]);
    for (const byte of block) {
      if (byte >= 248) continue;
      out.push(SAS_ALPHABET[byte % SAS_ALPHABET.length]!);
      if (out.length === SAS_LENGTH) break;
    }
  }
  let code = "";
  for (let row = 0; row < SAS_ROWS; row++) code += out.slice(row * SAS_COLS, (row + 1) * SAS_COLS).join("");
  return code;
}

export interface ShortSasCheck {
  input: string;
  /** Exactly one substitution, insertion or deletion away from the code. */
  nearMiss: boolean;
  ok: boolean;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Compare a read-back code with the expected one, ignoring case and space.
 * A distance-1 input is a near miss: do not accept it, ask again.
 */
export function checkShortSas(expected: string, input: string): ShortSasCheck {
  const norm = (s: string): string => s.replace(/\s+/g, "").toUpperCase();
  const want = norm(expected);
  if (want.length === 0) throw new Error("expected code is empty");
  const got = norm(input);
  if (got === want) return { input, nearMiss: false, ok: true };
  return { input, nearMiss: levenshtein(got, want) <= 1, ok: false };
}

/** What a caller should do with the nearest check. */
export function shortSasVerdict(check: ShortSasCheck): "accept" | "ask-again" | "reject" {
  if (check.ok) return "accept";
  return check.nearMiss ? "ask-again" : "reject";
}

export interface WipeProof {
  device: string;
  /** ISO 8601 instant the proof was taken. */
  at: string;
  /** Lowercase hex sha256 over the ordered material. */
  sha256: string;
}

/**
 * Hash ordered wipe material so the result can be re-checked later. Each part
 * is length-prefixed, so moving a byte between two parts changes the hash.
 */
export function proveWipe(device: string, material: readonly (string | Buffer)[], at?: string): WipeProof {
  if (device.length === 0) throw new Error("device is empty");
  const h = createHash("sha256");
  h.update(`E(O)N MIL wipe:${device}:${material.length}:`);
  for (const part of material) {
    const buf = typeof part === "string" ? Buffer.from(part, "utf8") : part;
    h.update(String(buf.length));
    h.update(":");
    h.update(buf);
  }
  const iso = at ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(iso))) throw new Error(`at is not a date: ${iso}`);
  return { device, at: new Date(iso).toISOString(), sha256: h.digest("hex") };
}

export interface MilUsageTotals {
  sessionCount: number;
  durationSec: number;
  framesByKind: Record<FrameKind, number>;
  /** Sessions abandoned in the current epoch. */
  aborted: number;
}

export interface MilUsageEpochReport {
  epoch: number;
  sessionCount: number;
  durationSec: number;
  framesByKind: Record<FrameKind, number>;
  aborted: number;
}

export interface MilUsageMeter {
  /** Current epoch, starts at 1 (epoch 0 is pairing itself). */
  readonly milEpoch: number;
  start(sessionId: string): void;
  frame(kind: FrameKind): void;
  end(sessionId: string): void;
  /** End an open session without a duration and count it as aborted. */
  abort(sessionId: string): void;
  /** Count one of something. Negative, fractional or NaN counts throw; the meter stays as it was. */
  add(sessions?: number, frames?: Partial<Record<FrameKind, number>>, durationSec?: number): void;
  /** Roll to the next epoch. Totals carry over; only the epoch counter resets. */
  rotate(): void;
  totals(): MilUsageTotals;
  byEpoch(): MilUsageEpochReport[];
}

function count(n: number | undefined, what: string): number {
  if (n === undefined) return 0;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new Error(`${what} must be a finite number, got ${n}`);
  if (n < 0) throw new Error(`${what} must not be negative, got ${n}`);
  if (!Number.isInteger(n)) throw new Error(`${what} must be an integer, got ${n}`);
  return n;
}

function zeroFrames(): Record<FrameKind, number> {
  return { voice: 0, text: 0, control: 0 };
}

/** Aggregate-only MIL usage meter: counts and seconds, never content. */
export function createMilUsageMeter(): MilUsageMeter {
  let milEpoch = 1;
  const totals: MilUsageTotals = { sessionCount: 0, durationSec: 0, framesByKind: zeroFrames(), aborted: 0 };
  const perEpoch: MilUsageEpochReport[] = [report(1)];
  const open = new Map<string, number>();

  function report(epoch: number): MilUsageEpochReport {
    return { epoch, sessionCount: 0, durationSec: 0, framesByKind: zeroFrames(), aborted: 0 };
  }

  function current(): MilUsageEpochReport {
    return perEpoch[perEpoch.length - 1]!;
  }

  function bump(delta: MilUsageTotals): void {
    totals.sessionCount += delta.sessionCount;
    totals.durationSec += delta.durationSec;
    totals.aborted += delta.aborted;
    for (const k of Object.keys(delta.framesByKind) as FrameKind[]) {
      totals.framesByKind[k] += delta.framesByKind[k];
      current().framesByKind[k] += delta.framesByKind[k];
    }
    current().sessionCount += delta.sessionCount;
    current().durationSec += delta.durationSec;
    current().aborted += delta.aborted;
  }

  return {
    get milEpoch() {
      return milEpoch;
    },
    start(sessionId) {
      if (sessionId.length === 0) throw new Error("session id is empty");
      if (open.has(sessionId)) throw new Error(`session ${sessionId} already open`);
      open.set(sessionId, Date.now());
    },
    frame(kind) {
      const delta: MilUsageTotals = { sessionCount: 0, durationSec: 0, framesByKind: zeroFrames(), aborted: 0 };
      delta.framesByKind[kind] = 1;
      bump(delta);
    },
    end(sessionId) {
      const started = open.get(sessionId);
      if (started === undefined) throw new Error(`session ${sessionId} not open`);
      open.delete(sessionId);
      const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
      bump({ sessionCount: 1, durationSec: seconds, framesByKind: zeroFrames(), aborted: 0 });
    },
    abort(sessionId) {
      if (!open.delete(sessionId)) throw new Error(`session ${sessionId} not open`);
      bump({ sessionCount: 0, durationSec: 0, framesByKind: zeroFrames(), aborted: 1 });
    },
    add(sessions, frames, durationSec) {
      const delta: MilUsageTotals = {
        sessionCount: count(sessions, "sessions"),
        durationSec: count(durationSec, "durationSec"),
        framesByKind: zeroFrames(),
        aborted: 0,
      };
      for (const k of ["voice", "text", "control"] as const) delta.framesByKind[k] = count(frames?.[k], `frames.${k}`);
      bump(delta);
    },
    rotate() {
      milEpoch++;
      perEpoch.push(report(milEpoch));
    },
    totals() {
      return { ...totals, framesByKind: { ...totals.framesByKind } };
    },
    byEpoch() {
      return perEpoch.map((r) => ({ ...r, framesByKind: { ...r.framesByKind } }));
    },
  };
}
