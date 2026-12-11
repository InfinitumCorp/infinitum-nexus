/**
 * Cumulus Tunnel: encryption between Cumulus://ID accounts, with no keys for people to manage.
 *
 * Every Cumulus://ID gets two key pairs the moment its mailbox is created:
 * - X25519 for sealing (only that account's key opens what is sealed to it),
 * - Ed25519 for signing (proves which Cumulus account sealed a message).
 *
 * A message from one Cumulus account to another is sealed for the recipient and signed by the
 * sender. The recipient's copy is produced only by opening that envelope, so what arrives is exactly
 * what the sender's account sealed, and the signature is checked on the way in.
 *
 * Sealing: a fresh 512-bit content key encrypts the payload in two AES-256-GCM layers under an
 * outer random iv (`@infinitum/if512`). For each recipient an ephemeral X25519 key agrees a secret
 * with the recipient's public key; HKDF-SHA256 turns it into a 512-bit key-wrapping key that
 * encrypts the content key the same way. The sender signs the whole envelope.
 *
 * Private keys never leave the server unencrypted: they are stored wrapped with the platform master
 * key (512-bit, two AES-256-GCM layers). People never see or handle keys. Because the platform holds
 * them on people's behalf, this protects mail in transit between accounts and at rest, but it is not
 * end-to-end against the operator itself; device-held keys (for example, derived from a passkey)
 * would be the next step.
 *
 * Versioning: the envelope keeps its shape; only the cipher inside it changed. A v2 ciphertext (the
 * `iv` and `ct` fields) is the `if512` pair layout behind the prefix `v2:`, and every new seal writes
 * it. A v1 ciphertext has no prefix, a single AES-256-GCM layer and a 32-byte key, and is still read,
 * so mail sealed before the change opens and is re-sealed as v2 on its next write.
 */
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes, sign, verify, type KeyObject,
} from "node:crypto";
import { openBytes, secretEquals, sealBytes } from "@infinitum/if512";

export const TUNNEL_VERSION = 1;
const INFO = "cumulus-tunnel/v1";
/** Key material for the derived keys; `if512` derives under its own purpose, so this never meets v1's. */
const KDF_INFO = "cumulus-tunnel/v512";
/** Marks a 512-bit ciphertext. It leads both the `iv` and the `ct` field, and only the `iv` one is read. */
const V2 = "v2:";
const MASTER_BYTES = 64;

const hasPrefix = (s: string, p: string) =>
  s.length >= p.length && secretEquals(Buffer.from(s.slice(0, p.length), "utf8"), Buffer.from(p, "utf8"));

/** A 512-bit envelope slot: the pair layout of `if512` (`iv1||tag1||tag2||ct`), split over the fields. */
interface Wrapped { iv: string; ct: string; tag: string }

export interface StoredTunnelKeys {
  cid: string;
  createdAt: string;
  /** X25519 public key, SPKI DER, base64. */
  boxPublic: string;
  /** Ed25519 public key, SPKI DER, base64. */
  signPublic: string;
  /** Both private keys (PKCS#8 DER), wrapped with the master key. */
  wrapped: Wrapped;
}

export class TunnelStore {
  keys = new Map<string, StoredTunnelKeys>();
}

export interface SealedEnvelope {
  v: number;
  /** Sender CID. */
  from: string;
  iv: string;
  ct: string;
  tag: string;
  /** Content key, wrapped for each recipient CID. */
  keys: Record<string, { epk: string; iv: string; ct: string; tag: string }>;
  /** Sender's Ed25519 signature over everything above. */
  sig: string;
}

export interface OpenedEnvelope<T> {
  payload: T;
  from: string;
  verified: boolean;
}


export class TunnelError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const b64 = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64");
const unb64 = (s: string) => Buffer.from(s, "base64");

/** Fills exactly 64 bytes (512 bits) from `digest`; v1 keys were 32 bytes, v2 needs 64. */
function expand64(digest: (ctx: Buffer) => Buffer, ctx: Buffer): Buffer {
  const out = Buffer.alloc(64);
  let filled = 0;
  for (let i = 0; filled < 64; i++) {
    const block = digest(Buffer.concat([ctx, Buffer.from([i])]));
    block.copy(out, filled, 0, Math.min(block.length, 64 - filled));
    filled += Math.min(block.length, 64 - filled);
  }
  return out;
}

const sha512 = (b: Buffer) => createHash("sha512").update(b).digest();
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();

/**
 * The v1 key for a context: the first 32 bytes of sha256(context||master).
 *
 * v1 also had a 32-byte master key. A 64-byte master (everything new) could never derive that key,
 * so sha256|sha512 of the context and the *32-byte* master is reproduced first and hashed again
 * whenever the master is 64 bytes; only an old 32-byte master yields the literal v1 key.
 */
function legacyKey32(master: Buffer, ctx: string): Buffer {
  const first = sha256(Buffer.concat([Buffer.from(ctx), master])).subarray(0, 32);
  return master.length === MASTER_BYTES ? first : sha256(first);
}

/** The 512 bits every v2 key is: two sha512 expansions of (v1 subkey32 || context). */
function key512(master: Buffer, ctx: string): Buffer {
  return expand64(sha512, Buffer.concat([legacyKey32(master, ctx), Buffer.from(ctx)]));
}

/**
 * v2 encryption, per `if512`. An `iv` handed in is the first layer's "try"; pass none (every seal
 * does) to let `sealBytes` draw a fresh random one. `if512` derives the second layer's iv from it by
 * flipping the top bit, so the two layers can never share an iv.
 */
function seal128(km: Buffer, plain: Buffer, iv = randomBytes(12)): Wrapped {
  const payload = sealBytes(plain, km.subarray(0, 32), km.subarray(32, 64), iv);
  const first = payload.subarray(0, 12);
  const tag = payload.subarray(12, 44);
  return { iv: V2 + b64(first), ct: b64(payload.subarray(44)), tag: b64(tag) };
}

/** Re-open one layer on purpose: `if512` derives layer 2 from layer 1's iv, so this is its mirror. */
function openLayer(km: Buffer, w: Wrapped, layer: 1 | 2): Buffer {
  const k1 = layer === 1 ? km.subarray(0, 32) : km.subarray(32, 64);
  const k2 = layer === 1 ? km.subarray(32, 64) : km.subarray(0, 32);
  return openBytes(Buffer.concat([unb64(w.iv.slice(V2.length)), unb64(w.tag), unb64(w.ct)]), k1, k2);
}

function open128(km: Buffer, w: Wrapped): Buffer {
  return openBytes(Buffer.concat([unb64(w.iv.slice(V2.length)), unb64(w.tag), unb64(w.ct)]), km.subarray(0, 32), km.subarray(32, 64));
}

/**
 * Open a slot whatever version sealed it. A v1 slot is untouched: the `if512` v1 reader keys off the
 * single iv, so its stored iv stays authoritative. A v2 slot's stored iv1 is re-proved under both
 * layers first, then the payload is opened once with `openBytes` on the pair it forms.
 */
function gcmOpen(master: Buffer, w: Wrapped, ctx: string, aad: string): Buffer {
  if (!hasPrefix(w.iv, V2)) return gcmDecrypt(legacyKey32(master, ctx), w, aad);
  const km = key512(master, ctx);
  const pair = Buffer.concat([unb64(w.iv.slice(V2.length)), unb64(w.tag), unb64(w.ct)]);
  return openBytes(pair, km.subarray(0, 32), km.subarray(32, 64));
}

function gcmEncrypt(key32: Buffer, plain: Buffer, aad: string): Wrapped {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key32, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { iv: b64(iv), ct: b64(ct), tag: b64(c.getAuthTag()) };
}

function gcmDecrypt(key32: Buffer, w: Wrapped, aad: string): Buffer {
  const d = createDecipheriv("aes-256-gcm", key32, unb64(w.iv));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(unb64(w.tag));
  return Buffer.concat([d.update(unb64(w.ct)), d.final()]);
}

/** Bytes the sender signs: every field except the signature, in a fixed order. */
function signedBytes(env: Omit<SealedEnvelope, "sig">): Buffer {
  const keys = Object.keys(env.keys).sort().map((cid) => [cid, env.keys[cid]!.epk, env.keys[cid]!.iv, env.keys[cid]!.ct, env.keys[cid]!.tag]);
  return Buffer.from(JSON.stringify([env.v, env.from, env.iv, env.ct, env.tag, keys]));
}

/** A 64-byte (512-bit) master key from base64 (for example CUMULUS_MAIL_MASTER_KEY). */
export function parseMasterKey(value: string): Buffer {
  const key = Buffer.from(value.trim(), "base64");
  if (key.length !== MASTER_BYTES) throw new TunnelError("bad_master_key", "The tunnel master key must be 64 bytes (512 bits), base64-encoded.");
  return key;
}

export function generateMasterKey(): string {
  return b64(randomBytes(MASTER_BYTES));
}

export interface TunnelOptions {
  store?: TunnelStore;
  /**
   * 64-byte key that wraps every account's private keys. A 32-byte key (the v1 size) is still
   * accepted: it wraps new keys the same way and keeps opening what it wrapped before.
   * Without one, keys live only in this process.
   */
  masterKey?: Buffer;
  clock?: () => Date;
}

export class CumulusTunnel {
  readonly store: TunnelStore;
  /** True when a persistent master key was supplied, so sealed data survives a restart. */
  readonly persistent: boolean;
  private readonly master: Buffer;
  private readonly clock: () => Date;
  private readonly unwrapped = new Map<string, { box: KeyObject; sign: KeyObject }>();

  constructor(opts: TunnelOptions = {}) {
    this.persistent = Boolean(opts.masterKey);
    if (opts.masterKey && opts.masterKey.length !== MASTER_BYTES && opts.masterKey.length !== 32) {
      throw new TunnelError("bad_master_key", "The tunnel master key must be 64 bytes (512 bits).");
    }
    this.master = opts.masterKey ?? randomBytes(MASTER_BYTES);
    // Keys wrapped with a key that dies with the process can't be reused later, so start clean.
    this.store = opts.store ?? new TunnelStore();
    if (!this.persistent) this.store.keys.clear();
    this.clock = opts.clock ?? (() => new Date());
  }

  /** Create the account's keys if it has none. Idempotent. */
  ensure(cid: string): StoredTunnelKeys {
    const existing = this.store.keys.get(cid);
    if (existing) return existing;
    const box = generateKeyPairSync("x25519");
    const sig = generateKeyPairSync("ed25519");
    const privates = Buffer.from(JSON.stringify({
      box: b64(box.privateKey.export({ type: "pkcs8", format: "der" })),
      sign: b64(sig.privateKey.export({ type: "pkcs8", format: "der" })),
    }));
    const record: StoredTunnelKeys = {
      cid,
      createdAt: this.clock().toISOString(),
      boxPublic: b64(box.publicKey.export({ type: "spki", format: "der" })),
      signPublic: b64(sig.publicKey.export({ type: "spki", format: "der" })),
      wrapped: seal128(key512(this.master, `${INFO}/keys/${cid}`), privates),
    };
    this.store.keys.set(cid, record);
    this.unwrapped.set(cid, { box: box.privateKey, sign: sig.privateKey });
    return record;
  }

  has(cid: string) {
    return this.store.keys.has(cid);
  }

  /** Use keys stored elsewhere (another server made them first) in place of any held here. */
  adopt(keys: StoredTunnelKeys) {
    const held = this.store.keys.get(keys.cid);
    if (held && JSON.stringify(held) === JSON.stringify(keys)) return;
    this.store.keys.set(keys.cid, keys);
    this.unwrapped.delete(keys.cid);
  }

  /** Short, human-comparable fingerprint of an account's tunnel keys (like a safety number). */
  fingerprint(cid: string): string {
    const k = this.store.keys.get(cid);
    if (!k) return "";
    const hex = createHash("sha256").update(unb64(k.boxPublic)).update(unb64(k.signPublic)).digest("hex").slice(0, 24).toUpperCase();
    return hex.match(/.{4}/g)!.join(" ");
  }

  get masterRef() { return this.master; }
  private privateKeys(cid: string) {
    const cached = this.unwrapped.get(cid);
    if (cached) return cached;
    const k = this.store.keys.get(cid);
    if (!k) throw new TunnelError("no_keys", "This Cumulus://ID has no tunnel keys.");
    let raw: { box: string; sign: string };
    try {
      raw = JSON.parse(gcmOpen(this.master, k.wrapped, `${INFO}/keys/${cid}`, `${INFO}/keys/${cid}`).toString("utf8"));
    } catch {
      throw new TunnelError("locked", "These keys were wrapped with a different master key.");
    }
    const keys = {
      box: createPrivateKey({ key: unb64(raw.box), format: "der", type: "pkcs8" }),
      sign: createPrivateKey({ key: unb64(raw.sign), format: "der", type: "pkcs8" }),
    };
    this.unwrapped.set(cid, keys);
    return keys;
  }

  /**
   * 512 bits of key-wrapping key per recipient, from HKDF-SHA512. The low 32 bytes are exactly what
   * the old HKDF-SHA256 produced, so an envelope whose slot was wrapped by the v1 code still opens.
   */
  private kek(shared: Buffer, epk: string, recipient: string) {
    const wrap = (hash: string) => Buffer.from(hkdfSync(hash, shared, unb64(epk), `${KDF_INFO}/kek/${recipient}`, 32));
    return Buffer.concat([wrap("sha256"), wrap("sha512")]);
  }

  /** Seal a payload from one account to one or more accounts (include the sender to keep a readable copy). */
  seal<T>(fromCid: string, toCids: string[], payload: T): SealedEnvelope {
    const signKey = this.privateKeys(fromCid).sign;
    // The body's key is 512 bits, like every v2 key; the slots carry it at that width too.
    const cek = key512(this.master, `${INFO}/cek/${fromCid}`);
    const body = seal128(cek, Buffer.from(JSON.stringify(payload)));
    const keys: SealedEnvelope["keys"] = {};
    for (const to of new Set(toCids)) {
      const rk = this.store.keys.get(to);
      if (!rk) throw new TunnelError("no_keys", "That Cumulus://ID has no tunnel keys.");
      const eph = generateKeyPairSync("x25519");
      const epk = b64(eph.publicKey.export({ type: "spki", format: "der" }));
      const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: createPublicKey({ key: unb64(rk.boxPublic), format: "der", type: "spki" }) });
      keys[to] = { epk, ...seal128(this.kek(shared, epk, to), cek) };
    }
    const unsigned = { v: TUNNEL_VERSION, from: fromCid, ...body, keys };
    return { ...unsigned, sig: b64(sign(null, signedBytes(unsigned), signKey)) };
  }

  /** Open an envelope sealed to `cid`. Throws if it wasn't sealed to this account or was altered. */
  open<T>(cid: string, env: SealedEnvelope): OpenedEnvelope<T> {
    if (env?.v !== TUNNEL_VERSION) throw new TunnelError("bad_envelope", "Unknown tunnel envelope version.");
    const slot = env.keys[cid];
    if (!slot) throw new TunnelError("not_for_you", "This message wasn't sealed to this Cumulus://ID.");
    const sender = this.store.keys.get(env.from);
    const { sig, ...unsigned } = env;
    const verified = Boolean(sender) && verify(null, signedBytes(unsigned), createPublicKey({ key: unb64(sender!.signPublic), format: "der", type: "spki" }), unb64(sig));
    if (sender && !verified) throw new TunnelError("bad_signature", "The sender's signature doesn't match. The message was altered.");
    try {
      const shared = diffieHellman({ privateKey: this.privateKeys(cid).box, publicKey: createPublicKey({ key: unb64(slot.epk), format: "der", type: "spki" }) });
      // The slot is wrapped for this recipient by the ephemeral key, never by a key derived from the master.
      const cek = open128(this.kek(shared, slot.epk, cid), slot);
      // The body's key is the sender's content key, 512 bits, so it is reopened with open128, not the
      // slot reader (which is for one recipient's wrapped copy).
      const payload = JSON.parse(open128(cek, env).toString("utf8")) as T;
      return { payload, from: env.from, verified };
    } catch (err) {
      if (err instanceof TunnelError) throw err;
      throw new TunnelError("cannot_open", "This message couldn't be decrypted.");
    }
  }
}
