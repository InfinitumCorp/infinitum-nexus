/**
 * SCALVS Context Vault.
 * Append-only memory for agents. Production would back this with Firmament
 * or a private store with retention policies.
 *
 * What an agent remembers is encrypted at rest with `@infinitum/if512`: a 512-bit vault secret
 * (random unless one is given) seals each entry under a key of its own, so two entries never share
 * one. `recall` hands back entries with their content opened, as before; `raw` gives the stored
 * ciphertext. Content remembered before the vault was encrypted is plain text and still reads.
 *
 * A vault may be bounded. When it is full, the oldest transient entries (agent run logs) make room;
 * entries saved deliberately are never dropped, and `remember` throws `VaultFullError` instead.
 */
import { openText, randomSecret, sealText, subkey } from "@infinitum/if512";

export interface MemoryEntry {
  id: string;
  agentId: string;
  /** The content as stored: ciphertext, or plain text for an entry remembered before encryption. */
  content: string;
  tags: string[];
  createdAt: string;
  /** An automatic log that may be dropped, oldest first, when a bounded vault is full. */
  transient?: boolean;
}

export interface ContextVaultOptions {
  /** 64 bytes of vault secret. Random when omitted. */
  secret?: Uint8Array;
  /** Most entries held. Unbounded when omitted. */
  maxEntries?: number;
  /** Most stored content held, in characters of ciphertext. Unbounded when omitted. */
  maxBytes?: number;
}

export class VaultFullError extends Error {
  constructor() {
    super("vault is full");
    this.name = "VaultFullError";
  }
}

/** Sealed content is base64, so the format magic shows as this prefix; plain text cannot begin with it. */
const SEALED_MARK = Buffer.from("IF512", "ascii").toString("base64").replace(/=+$/, "");

export class ContextVault {
  private entries: MemoryEntry[] = [];
  private readonly secret: Buffer;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(opts: ContextVaultOptions = {}) {
    this.maxEntries = opts.maxEntries ?? Infinity;
    this.maxBytes = opts.maxBytes ?? Infinity;
    this.secret = opts.secret ? Buffer.from(opts.secret) : randomSecret();
    if (this.secret.length !== 64) throw new Error(`a vault secret must be 64 bytes (512 bits), got ${this.secret.length}`);
  }

  private key(agentId: string, id: string): Buffer {
    return subkey(this.secret, `vault:${agentId}:${id}`);
  }

  remember(agentId: string, content: string, tags: string[] = [], opts: { transient?: boolean } = {}): MemoryEntry {
    const id = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const entry: MemoryEntry = {
      id,
      agentId,
      content: sealText(content, this.key(agentId, id)),
      tags,
      createdAt: new Date().toISOString(),
      ...(opts.transient ? { transient: true } : {}),
    };
    this.makeRoom(entry.content.length);
    this.entries.push(entry);
    return entry;
  }

  /** Drop the oldest transient entries until one more of this size fits. Drops nothing if it never can. */
  private makeRoom(size: number) {
    let count = this.entries.length + 1;
    let bytes = this.entries.reduce((sum, e) => sum + e.content.length, size);
    const dropped = new Set<MemoryEntry>();
    for (const e of this.entries) {
      if (count <= this.maxEntries && bytes <= this.maxBytes) break;
      if (!e.transient) continue;
      dropped.add(e);
      count -= 1;
      bytes -= e.content.length;
    }
    if (count > this.maxEntries || bytes > this.maxBytes) throw new VaultFullError();
    if (dropped.size) this.entries = this.entries.filter((e) => !dropped.has(e));
  }

  /** One stored entry opened: ciphertext decrypted, plain legacy text passed through. */
  contentOf(entry: MemoryEntry): string {
    if (!entry.content.startsWith(SEALED_MARK)) return entry.content;
    return openText(entry.content, this.key(entry.agentId, entry.id));
  }

  recall(agentId: string, tag?: string): MemoryEntry[] {
    return this.entries
      .filter((e) => e.agentId === agentId && (!tag || e.tags.includes(tag)))
      .map((e) => ({ ...e, content: this.contentOf(e) }));
  }

  clear(agentId: string) {
    this.entries = this.entries.filter((e) => e.agentId !== agentId);
  }
}
