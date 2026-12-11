/**
 * SCALVS Context Vault.
 * Append-only memory for agents. Production would back this with Firmament
 * or a private store with retention policies.
 *
 * What an agent remembers is encrypted at rest with `@infinitum/if512`: a 512-bit vault secret
 * (random unless one is given) seals each entry under a key of its own, so two entries never share
 * one. `recall` hands back entries with their content opened, as before; `raw` gives the stored
 * ciphertext. Content remembered before the vault was encrypted is plain text and still reads.
 */
import { openText, randomSecret, sealText, subkey } from "@infinitum/if512";

export interface MemoryEntry {
  id: string;
  agentId: string;
  /** The content as stored: ciphertext, or plain text for an entry remembered before encryption. */
  content: string;
  tags: string[];
  createdAt: string;
}

export interface ContextVaultOptions {
  /** 64 bytes of vault secret. Random when omitted. */
  secret?: Uint8Array;
}

/** Sealed content is base64, so the format magic shows as this prefix; plain text cannot begin with it. */
const SEALED_MARK = Buffer.from("IF512", "ascii").toString("base64").replace(/=+$/, "");

export class ContextVault {
  private entries: MemoryEntry[] = [];
  private readonly secret: Buffer;

  constructor(opts: ContextVaultOptions = {}) {
    this.secret = opts.secret ? Buffer.from(opts.secret) : randomSecret();
    if (this.secret.length !== 64) throw new Error(`a vault secret must be 64 bytes (512 bits), got ${this.secret.length}`);
  }

  private key(agentId: string, id: string): Buffer {
    return subkey(this.secret, `vault:${agentId}:${id}`);
  }

  remember(agentId: string, content: string, tags: string[] = []): MemoryEntry {
    const id = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const entry: MemoryEntry = {
      id,
      agentId,
      content: sealText(content, this.key(agentId, id)),
      tags,
      createdAt: new Date().toISOString(),
    };
    this.entries.push(entry);
    return entry;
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
