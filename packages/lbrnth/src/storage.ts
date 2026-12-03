import { MAX_SNAPSHOT_FILE_BYTES } from "./limits.ts";
import { ENC_V2, LEGACY_V1_KEY_BYTES, ORG_KEY_V2_BYTES, openV1, openV2, sealV2, sha512Hex } from "./cipher512.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, openSync, closeSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { LabyrinthStorage, Organization } from "./model.ts";

type Row = { id: string; format?: string; nonce: string; tag: string; ciphertext: string };

/**
 * Encrypted single-file snapshot with one key per client organization. Keys never enter the snapshot.
 * Writes are always "lbrnth-enc-v2" (512-bit org keys, AES-256-GCM then ChaCha20-Poly1305).
 * Reads accept v1 (AES-256-GCM only) rows only when `legacyKeyForOrg` is supplied; a save rewrites them as v2.
 * Atomic snapshot CAS with one active service writer.
 */
export class EncryptedFileStorage implements LabyrinthStorage {
  readonly #path: string;
  readonly #key: (orgId: string) => Uint8Array;
  readonly #legacyKey: ((orgId: string) => Uint8Array) | undefined;
  #revision: string | null = null;
  #digest(raw: string) { return sha512Hex(raw); }
  /** keyForOrg returns the 64-byte v2 org key; legacyKeyForOrg returns the 32-byte v1 key (read-only). */
  constructor(path: string, keyForOrg: (orgId: string) => Uint8Array, legacyKeyForOrg?: (orgId: string) => Uint8Array) {
    this.#path = path; this.#key = keyForOrg; this.#legacyKey = legacyKeyForOrg;
  }
  #getKey(orgId: string) {
    const key = this.#key(orgId);
    if (key.byteLength !== ORG_KEY_V2_BYTES) throw new Error("Labyrinth requires a 64-byte per-organization key");
    return key;
  }
  #readSnapshot(): string {
    if (statSync(this.#path).size > MAX_SNAPSHOT_FILE_BYTES) throw new Error("Labyrinth encrypted snapshot exceeds capacity");
    return readFileSync(this.#path, "utf8");
  }
  #open(row: Row): Organization {
    if (typeof row.id !== "string") throw new Error("Invalid organization manifest");
    const ciphertext = Buffer.from(row.ciphertext, "base64");
    if (row.format === ENC_V2) {
      const org = JSON.parse(openV2(this.#getKey(row.id), row.id, `LBRNTH:${ENC_V2}:${row.id}`, {
        nonce: Buffer.from(row.nonce, "base64"), tag: Buffer.from(row.tag, "base64"), ciphertext,
      }).toString("utf8")) as Organization;
      if (org.id !== row.id) throw new Error("Organization mismatch");
      return org;
    }
    if (row.format !== undefined) throw new Error("Unsupported encryption format");
    // v1 rows: legacy read only, and only with the explicit legacy key for this org.
    if (!this.#legacyKey) throw new Error("Labyrinth v1 snapshot needs the legacy key; configure LBRNTH_LEGACY_MASTER_KEY or migrate first");
    const legacy = this.#legacyKey(row.id);
    if (legacy.byteLength !== LEGACY_V1_KEY_BYTES) throw new Error("Labyrinth legacy key must be 32 bytes");
    const nonce = Buffer.from(row.nonce, "base64");
    const tag = Buffer.from(row.tag, "base64");
    if (nonce.length !== 12 || tag.length !== 16) throw new Error("Invalid encryption envelope");
    const org = JSON.parse(openV1(legacy, `LBRNTH:1:${row.id}`, nonce, tag, ciphertext).toString("utf8")) as Organization;
    if (org.id !== row.id) throw new Error("Organization mismatch");
    return org;
  }
  load(): Organization[] {
    if (!existsSync(this.#path)) { this.#revision = null; return []; }
    const raw = this.#readSnapshot();
    const file = JSON.parse(raw);
    if ((file.version !== 1 && file.version !== 2) || !Array.isArray(file.organizations)) throw new Error("Unsupported Labyrinth snapshot");
    const ids = new Set<string>();
    const orgs = file.organizations.map((row: Row) => {
      if (typeof row.id !== "string" || ids.has(row.id)) throw new Error("Invalid organization manifest");
      ids.add(row.id);
      return this.#open(row);
    });
    this.#revision = this.#digest(raw);
    return orgs;
  }
  save(orgs: Organization[]): void {
    const organizations: Row[] = orgs.map(org => {
      const sealed = sealV2(this.#getKey(org.id), org.id, `LBRNTH:${ENC_V2}:${org.id}`, JSON.stringify(org));
      return {
        id: org.id, format: ENC_V2,
        nonce: sealed.nonce.toString("base64"), tag: sealed.tag.toString("base64"), ciphertext: sealed.ciphertext.toString("base64"),
      };
    });
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    const temp = `${this.#path}.${randomUUID()}.tmp`;
    const raw = JSON.stringify({ version: 2, organizations });
    const revision = this.#digest(raw);
    if (Buffer.byteLength(raw) > MAX_SNAPSHOT_FILE_BYTES) throw new Error("Labyrinth encrypted snapshot exceeds capacity");
    // Exclusive file creation serializes cooperating writers, including separate processes.
    // A crashed writer leaves its lock: fail closed; the operator must verify/remove it.
    const lock = `${this.#path}.lock`;
    const fd = openSync(lock, "wx", 0o600);
    try {
      const current = existsSync(this.#path) ? this.#digest(this.#readSnapshot()) : null;
      if (current !== this.#revision) throw new Error("Labyrinth snapshot changed; reload the service before retrying (stale writer conflict)");
      writeFileSync(temp, raw, { mode: 0o600, flag: "wx", flush: true });
      renameSync(temp, this.#path);
      this.#revision = revision;
    } finally {
      // Cleanup must not turn a committed atomic replacement into a reported failure.
      // A lock that cannot be removed leaves subsequent writes fail-closed.
      for (const cleanup of [() => closeSync(fd), () => rmSync(temp, { force: true }), () => rmSync(lock)]) {
        try { cleanup(); } catch { /* Operator intervention required if a stale lock remains. */ }
      }
    }
  }
}
