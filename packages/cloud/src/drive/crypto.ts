/**
 * Drive encryption at rest, 512-bit.
 *
 * Two layers both run through `@infinitum/if512`, so every record and every file chunk is
 * sealed with an inner layer under k2 and an outer layer under k1 and carries two independent
 * GCM tags. Key material is 64 bytes (512 bits).
 *
 * Format versions. Ciphertext that is stored (or handed to a caller) carries a one-byte prefix:
 *
 *   v2  `c2:` + encrypted bytes   two if512 layers. What everything writes now.
 *   v1  no prefix                 one plain AES-256-GCM layer under a 32-byte key, written by
 *                                 Drive before the 512-bit roll-out. Read only, so existing
 *                                 drive content still downloads; the next write emits v2.
 *
 * File blobs keep their shape: the 8-byte `CCv1` header (magic + chunk size) says how the chunks
 * are segmented, and chunk *i* is sealed with the nonce from `chunkNonce(salt, i)`. Only the seal
 * itself changed, so v1 blobs keep their header and offsets and still open.
 *
 * Because both layers are GCM over the whole chunk, `if512` stores its iv1 inside the chunk and
 * appends tag1||tag2, while v1 derived the nonce from the stored salt and appended tag. The tag
 * count therefore differs per version: `tagOverhead`.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { openBytes, sealBytes } from "@infinitum/if512";
import { DriveError } from "./errors.ts";

/** Length of the key material every seal runs through: two 256-bit layer keys (see if512). */
export const KEY_BYTES = 64;
/** Legacy v1 key material: one AES-256-GCM key. */
export const LEGACY_KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const V2_TAG_BYTES = TAG_BYTES * 2;

/** Text form of the two stored layouts. */
const V1_PREFIX = "";
const V2_PREFIX = "c2:";
/** One magic keeps the field self-describing; the first byte after it is the version. */
const MAGIC = Buffer.from("CUMENC");
const SEALED_MAGIC = Buffer.from("c1:");
const SEALED_VERSION = 2;

const MAGIC_HDR = Buffer.from("CCv1");

function invalidKey(key: Buffer, what: string): DriveError {
  return new DriveError(500, "kms_config", `${what} must be ${KEY_BYTES} bytes (512-bit) key material`);
}

function splitKey(material: Buffer, which: string): { k1: Buffer; k2: Buffer } {
  if (material.length !== KEY_BYTES) throw invalidKey(material, which);
  return { k1: material.subarray(0, 32), k2: material.subarray(32) };
}

/** Seal under both layers. The nonce is derived by the caller (chunks) or drawn fresh. */
function sealUnder(material: Buffer, plain: Buffer, iv?: Buffer): Buffer {
  const { k1, k2 } = splitKey(material, "Key material");
  return sealBytes(plain, k1, k2, iv ?? randomBytes(IV_BYTES));
}

/** Open whatever {@link sealUnder} produced, for a seal already authenticated at the caller's level. */
function openSealed(material: Buffer, sealed: Buffer): Buffer {
  const { k1, k2 } = splitKey(material, "Key material");
  return openBytes(sealed, k1, k2);
}

/** The v1 inner layout: one AES-256-GCM key under a stored nonce. */
function sealLegacy(key: Buffer, plain: Buffer, iv: Buffer): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([enc, cipher.getAuthTag()]);
}

function openLegacy(key: Buffer, packed: Buffer, iv: Buffer): Buffer {
  if (packed.length < TAG_BYTES) throw new DriveError(500, "corrupt_blob", "Ciphertext is truncated");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(packed.subarray(packed.length - TAG_BYTES));
  return Buffer.concat([decipher.update(packed.subarray(0, packed.length - TAG_BYTES)), decipher.final()]);
}

/** How many tag bytes a packed value of this version carries. */
export function tagOverhead(version: number): number {
  return version === SEALED_VERSION ? V2_TAG_BYTES : TAG_BYTES;
}

/** Bytes one stored chunk adds to its plaintext: both tags, and for a v2 chunk the nonce in front. */
export function storedOverhead(dekLength: number): number {
  return tagOverhead(dekLength === KEY_BYTES ? SEALED_VERSION : 1) + (dekLength === KEY_BYTES ? IV_BYTES : 0);
}

/**
 * Length of the base64 text an empty seal of this version has. Measuring the plaintext length by
 * stripping that many characters is exact, because only the final base64 character of a written
 * text can be padding.
 */
export function sealOverhead(version: number): number {
  return Buffer.concat([MAGIC, Buffer.from([version]), Buffer.alloc(tagOverhead(version) + IV_BYTES)]).toString("base64").length;
}

/**
 * Master key material is read from the environment variable named by
 * CUMULUS_CLOUD_KMS_KEY_NAME. The name is configuration. The bytes are not
 * hardcoded and are not logged.
 */
export class MasterKey {
  readonly name: string;
  private readonly key: Buffer;

  constructor(name: string, key: Buffer) {
    if (key.length !== KEY_BYTES) throw invalidKey(key, `Environment variable ${name}`);
    this.name = name;
    this.key = key;
  }

  static fromEnv(env: NodeJS.ProcessEnv): MasterKey | null {
    const name = env.CUMULUS_CLOUD_KMS_KEY_NAME?.trim();
    if (!name) return null;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) {
      throw new DriveError(500, "kms_config", "CUMULUS_CLOUD_KMS_KEY_NAME must be the name of an environment variable");
    }
    const raw = env[name];
    if (!raw) throw new DriveError(500, "kms_config", `Environment variable ${name} is not set`);
    const key = Buffer.from(raw, "base64");
    if (key.length !== KEY_BYTES) throw invalidKey(key, `Environment variable ${name}`);
    return new MasterKey(name, key);
  }

  /**
   * Wrap a file DEK. Always two layers; a 64-byte DEK is what new files get, while a legacy
   * 32-byte DEK can still be wrapped again (for example when a v1 file is re-uploaded).
   */
  wrap(dek: Buffer): string {
    if (dek.length !== KEY_BYTES && dek.length !== LEGACY_KEY_BYTES) {
      throw invalidKey(dek, "File key");
    }
    const body = Buffer.concat([Buffer.from([SEALED_VERSION, dek.length]), sealUnder(this.key, dek)]);
    return Buffer.concat([SEALED_MAGIC, body]).toString("base64");
  }

  /** Open a wrapped DEK, both the prefixed layout and the tag||ct v1 layout written before it. */
  unwrap(wrapped: string): Buffer {
    const buf = Buffer.from(wrapped, "base64");
    if (buf.length > 3 && buf.subarray(0, 3).equals(SEALED_MAGIC)) return this.unwrapSealed(buf.subarray(3));
    // v1: iv(12) tag(16) ciphertext.
    if (buf.length < IV_BYTES + TAG_BYTES) throw new DriveError(500, "key_unwrap", "Wrapped file key is not valid");
    return this.unwrapLegacy(buf);
  }

  private unwrapSealed(body: Buffer): Buffer {
    const version = body[0];
    const dekBytes = body[1];
    if (version !== SEALED_VERSION || (dekBytes !== KEY_BYTES && dekBytes !== LEGACY_KEY_BYTES) || body.length < 2 + IV_BYTES + V2_TAG_BYTES) {
      throw new DriveError(500, "key_unwrap", "Wrapped file key is not valid");
    }
    try {
      const dek = openSealed(this.key, body.subarray(2));
      if (dek.length !== dekBytes) throw new Error("length");
      return dek;
    } catch {
      throw new DriveError(500, "key_unwrap", "Wrapped file key could not be opened");
    }
  }

  private unwrapLegacy(body: Buffer): Buffer {
    try {
      const dek = openLegacy(this.key, body.subarray(IV_BYTES + TAG_BYTES), body.subarray(0, IV_BYTES));
      if (dek.length !== LEGACY_KEY_BYTES) throw new Error("length");
      return dek;
    } catch {
      throw new DriveError(500, "key_unwrap", "Wrapped file key could not be opened");
    }
  }
}

/**
 * Record and field encryption under one key: a two-layer seal over a fresh nonce, drawn on every
 * call, prefixed with the format version so old single-layer records keep opening.
 */
export class AesGcm {
  private readonly key: Buffer;

  constructor(material: Buffer) {
    // 64 bytes for the two-layer format; a 32-byte key still opens records written before it.
    if (material.length !== KEY_BYTES && material.length !== LEGACY_KEY_BYTES) throw invalidKey(material, "Record key");
    this.key = material;
  }

  /**
   * Seal one record. The prefix makes the field self-describing, so a short call can never seal
   * bytes that carry a longer seal's overhead and would otherwise be cut short on the way back.
   */
  seal(plain: Buffer): Buffer {
    // A legacy 32-byte key has no second half to wrap in, so it seals in the v1 layout.
    if (this.key.length !== KEY_BYTES) return sealLegacy(this.key, plain, randomBytes(IV_BYTES));
    return Buffer.concat([MAGIC, Buffer.from([SEALED_VERSION]), sealUnder(this.key, plain)]);
  }

  /** Open a record from {@link seal}; a bare v1 single-layer value still opens. */
  open(sealed: Buffer): Buffer {
    if (sealed.length >= MAGIC.length + 1 && sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
      if (sealed[MAGIC.length] !== SEALED_VERSION) throw new DriveError(500, "corrupt_blob", "Unknown record format version");
      try {
        return openSealed(this.key, sealed.subarray(MAGIC.length + 1));
      } catch {
        throw new DriveError(500, "corrupt_blob", "Encrypted record failed authentication");
      }
    }
    // v1 stores only iv||tag||ct: the nonce was not kept, so it depends on a stored nonce.
    throw new DriveError(500, "corrupt_blob", "Record has no stored nonce; open it with openRecord");
  }

  /** Open a v1 record, whose nonce the caller kept beside the ciphertext. */
  openRecord(sealed: Buffer, iv: Buffer): Buffer {
    if (iv.length !== IV_BYTES) throw new DriveError(500, "corrupt_blob", "Record nonce is not valid");
    try {
      return openLegacy(this.key, sealed, iv);
    } catch {
      throw new DriveError(500, "corrupt_blob", "Encrypted record failed authentication");
    }
  }
}

export interface FileKey {
  dek: Buffer;
  salt: Buffer;
  wrapped: string | null;
}

export function newFileKey(master: MasterKey | null): FileKey | null {
  if (!master) return null;
  const dek = randomBytes(KEY_BYTES);
  const salt = randomBytes(4);
  return { dek, salt, wrapped: master.wrap(dek) };
}

export function chunkNonce(salt: Buffer, index: number): Buffer {
  if (salt.length !== 4) throw new DriveError(500, "corrupt_blob", "File salt is not valid");
  if (!Number.isSafeInteger(index) || index < 0) throw new DriveError(500, "corrupt_blob", "Chunk index is not valid");
  const nonce = Buffer.alloc(12);
  salt.copy(nonce, 0, 0, 4);
  nonce.writeBigUInt64BE(BigInt(index), 4);
  return nonce;
}

/**
 * Seal one file chunk. A 64-byte DEK gets both layers, a legacy 32-byte DEK the single one. A v2
 * chunk is exactly what `sealBytes` writes (nonce, both tags, body), which `storedOverhead` counts,
 * so a range can step over whole stored chunks.
 */
export function encryptChunk(dek: Buffer, salt: Buffer, index: number, plain: Buffer): Buffer {
  const iv = chunkNonce(salt, index);
  if (dek.length === KEY_BYTES) {
    const { k1, k2 } = splitKey(dek, "Key material");
    return sealBytes(plain, k1, k2, iv);
  }
  return sealLegacy(dek, plain, iv);
}

export function decryptChunk(dek: Buffer, salt: Buffer, index: number, packed: Buffer): Buffer {
  const iv = chunkNonce(salt, index);
  try {
    if (dek.length === KEY_BYTES) {
      if (packed.length < storedOverhead(dek.length)) throw new DriveError(500, "corrupt_blob", "Encrypted chunk is truncated");
      const { k1, k2 } = splitKey(dek, "Key material");
      return openBytes(packed, k1, k2);
    }
    return openLegacy(dek, packed, iv);
  } catch {
    throw new DriveError(500, "corrupt_blob", "Encrypted chunk failed authentication");
  }
}

export function header(chunkSize: number): Buffer {
  if (!Number.isInteger(chunkSize) || chunkSize < 1024 || chunkSize > 8 * 1024 * 1024) {
    throw new DriveError(500, "config", "Chunk size is out of range");
  }
  const h = Buffer.alloc(8);
  MAGIC_HDR.copy(h, 0);
  h.writeUInt32BE(chunkSize, 4);
  return h;
}

export function chunkPlainLength(plainSize: number, chunkSize: number, index: number): number {
  const start = index * chunkSize;
  if (start >= plainSize) return 0;
  return Math.min(chunkSize, plainSize - start);
}

/** Byte offset of chunk `index` inside an encrypted blob that starts with the 8-byte header. */
export function cipherOffset(plainSize: number, chunkSize: number, index: number, overhead: number = V2_TAG_BYTES): number {
  let offset = 8;
  for (let i = 0; i < index; i++) offset += chunkPlainLength(plainSize, chunkSize, i) + overhead;
  return offset;
}

/** Queues a readable so a consumer can pull an exact number of bytes. */
export class ByteQueue {
  private chunks: Buffer[] = [];
  private length = 0;
  private ended = false;
  private failed: Error | null = null;
  private waiters: (() => void)[] = [];

  push(buf: Buffer) {
    if (buf.length === 0 || this.ended) return;
    this.chunks.push(buf);
    this.length += buf.length;
    this.wake();
  }

  end() {
    this.ended = true;
    this.wake();
  }

  fail(err: Error) {
    this.failed = err;
    this.ended = true;
    this.wake();
  }

  private wake() {
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) waiter();
  }

  private wait(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** The number of bytes queued right now. */
  get size(): number {
    return this.length;
  }

  /** Read exactly n bytes, or a short final buffer when the source has ended. Null means clean EOF. */
  async readChunk(n: number): Promise<Buffer | null> {
    while (this.length < n && !this.ended) {
      if (this.failed) throw this.failed;
      await this.wait();
    }
    if (this.failed) throw this.failed;
    if (this.length === 0 && this.ended) return null;
    return this.takeReady(Math.min(n, this.length));
  }

  async take(n: number): Promise<Buffer> {
    while (this.length < n) {
      if (this.failed) throw this.failed;
      if (this.ended) throw new DriveError(500, "corrupt_blob", "Stored bytes ended before a full chunk");
      await this.wait();
    }
    return this.takeReady(n);
  }

  private takeReady(n: number): Buffer {
    const out = Buffer.alloc(n);
    let filled = 0;
    while (filled < n) {
      const head = this.chunks[0];
      if (!head) throw new DriveError(500, "corrupt_blob", "Stored bytes ended before a full chunk");
      const take = Math.min(head.length, n - filled);
      head.copy(out, filled, 0, take);
      filled += take;
      this.length -= take;
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
    }
    return out;
  }
}

export function pump(source: Readable, queue: ByteQueue) {
  void (async () => {
    try {
      for await (const chunk of source) queue.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      queue.end();
    } catch (err) {
      queue.fail(err instanceof Error ? err : new Error("read failed"));
    }
  })();
}

export function encryptPlaintext(source: Readable, dek: Buffer, salt: Buffer, chunkSize: number, chunkStart: number, withHeader: boolean): Readable {
  return Readable.from(generate());

  async function* generate(): AsyncGenerator<Buffer> {
    if (withHeader) yield header(chunkSize);
    const queue = new ByteQueue();
    pump(source, queue);
    let index = chunkStart;
    for (;;) {
      const piece = await queue.readChunk(chunkSize);
      if (!piece || piece.length === 0) return;
      yield encryptChunk(dek, salt, index, piece);
      index += 1;
    }
  }
}

/**
 * Pull the next `plain` plaintext bytes of one chunk. Sealed chunks have a fixed size, so a short
 * read at the end of a stream is a truncation rather than the end of that chunk.
 */
async function takeSealed(queue: ByteQueue, plain: number, overhead: number): Promise<Buffer> {
  try {
    return await queue.take(plain + overhead);
  } catch {
    throw new DriveError(500, "corrupt_blob", "Encrypted chunk is truncated");
  }
}

export function decryptPlaintext(source: Readable, dek: Buffer, salt: Buffer, plainSize: number): Readable {
  return Readable.from(generate());

  async function* generate(): AsyncGenerator<Buffer> {
    const overhead = storedOverhead(dek.length);
    const queue = new ByteQueue();
    pump(source, queue);
    const head = await queue.take(8);
    const chunkSize = readHeader(head);
    let remaining = plainSize;
    let index = 0;
    while (remaining > 0) {
      const n = Math.min(chunkSize, remaining);
      yield decryptChunk(dek, salt, index, await takeSealed(queue, n, overhead));
      remaining -= n;
      index += 1;
    }
  }
}

/** Decrypt ciphertext that has no file header (one multipart part). */
export function decryptPart(source: Readable, dek: Buffer, salt: Buffer, plainSize: number, chunkSize: number, chunkStart: number): Readable {
  return Readable.from(generate());

  async function* generate(): AsyncGenerator<Buffer> {
    const overhead = storedOverhead(dek.length);
    const queue = new ByteQueue();
    pump(source, queue);
    let remaining = plainSize;
    let index = chunkStart;
    while (remaining > 0) {
      const n = Math.min(chunkSize, remaining);
      yield decryptChunk(dek, salt, index, await takeSealed(queue, n, overhead));
      remaining -= n;
      index += 1;
    }
  }
}

/**
 * Decrypt an `end - start + 1` byte window of an encrypted blob that starts at plaintext `start`.
 * `beginBlob` skips the 8-byte header when the source is whole; pass false for a source that was
 * already positioned at `cipherStart`. The window may not run past the end of `plainSize`.
 */
export function decryptWindow(
  source: Readable,
  dek: Buffer,
  salt: Buffer,
  opts: { plainSize: number; start: number; end: number; chunkSize: number; beginBlob: boolean; cipherStart: number },
): Readable {
  return Readable.from(generate());

  async function* generate(): AsyncGenerator<Buffer> {
    const overhead = storedOverhead(dek.length);
    const queue = new ByteQueue();
    pump(source, queue);
    if (opts.beginBlob) await queue.take(8);
    const first = Math.floor(opts.start / opts.chunkSize);
    const last = Math.floor(opts.end / opts.chunkSize);
    // `cipherStart` is the stored start of the first chunk, counted from the blob start. Cover the
    // way from the header to that chunk in one step (the header included when it is still present);
    // a whole chunk, its nonce included, is then read from there.
    await queue.take(opts.cipherStart - cipherOffset(opts.plainSize, opts.chunkSize, first, overhead) + (opts.beginBlob ? 0 : 8));
    let skip = opts.start - first * opts.chunkSize;
    let need = opts.end - opts.start + 1;
    for (let index = first; index <= last && need > 0; index++) {
      const n = chunkPlainLength(opts.plainSize, opts.chunkSize, index);
      let slice = decryptChunk(dek, salt, index, await takeSealed(queue, n, overhead));
      if (skip) {
        slice = slice.subarray(Math.min(skip, slice.length));
        skip = 0;
      }
      if (slice.length > need) slice = slice.subarray(0, need);
      need -= slice.length;
      if (slice.length) yield slice;
    }
  }
}

export function readHeader(head: Buffer): number {
  if (head.length !== 8 || !head.subarray(0, 4).equals(MAGIC_HDR)) {
    throw new DriveError(500, "corrupt_blob", "Encrypted blob header is not valid");
  }
  const chunkSize = head.readUInt32BE(4);
  if (chunkSize < 1024 || chunkSize > 8 * 1024 * 1024) throw new DriveError(500, "corrupt_blob", "Encrypted blob chunk size is not valid");
  return chunkSize;
}

export function hashTap(maxBytes: number): { stream: Transform; result: () => { sha256: string; size: number } } {
  const hash = createHash("sha256");
  let size = 0;
  let done: { sha256: string; size: number } | null = null;
  const stream = new Transform({
    transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        cb(new DriveError(413, "too_large", "Upload exceeds the size limit"));
        return;
      }
      hash.update(buf);
      cb(null, buf);
    },
    flush(cb: TransformCallback) {
      done = { sha256: hash.digest("hex"), size };
      cb();
    },
  });
  return {
    stream,
    result() {
      if (!done) throw new DriveError(500, "checksum", "Checksum was not finished");
      return done;
    },
  };
}

export function capturePrefix(limit: number): { stream: Transform; prefix: () => Buffer } {
  const parts: Buffer[] = [];
  let got = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (got < limit) {
        const take = buf.subarray(0, limit - got);
        parts.push(Buffer.from(take));
        got += take.length;
      }
      cb(null, buf);
    },
  });
  return { stream, prefix: () => (parts.length ? Buffer.concat(parts) : Buffer.alloc(0)) };
}

export async function readAll(source: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of source) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return parts.length ? Buffer.concat(parts) : Buffer.alloc(0);
}

export function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}
