import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
/**
  version bigint NOT NULL DEFAULT 1,
 * owner, aliases, tasks, contacts, Clean state), per message (mail_messages), per address or alias
ALTER TABLE ${s}.mail_mailboxes ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
 * (mail_addresses) and per outbound job (mail_outbound). A write touches only the messages that changed.
 *
 * - A mailbox read takes the row lock (SELECT ... FOR UPDATE), so inside one request only one transaction holds it.
 * - Addresses are claimed with INSERT ... ON CONFLICT, so two people cannot take the same one.
 * - Due outbound jobs are read with FOR UPDATE SKIP LOCKED, only as many as a sender takes: two
 *   senders running at once take different jobs, and none is sent twice.
 * - With a tunnel, message subjects, bodies and attachments are sealed to the owner before they're
 *   written (the same envelopes as the snapshot's at-rest sealing) and opened when read; an outbound
 *   job's subject and body are sealed to its sender. The tunnel keys themselves (wrapped with the
 *   master key) are kept in mail_tunnel_keys, so every server seals and opens with the same keys.
 *
 * The connection is passed in (a `pg` client inside the request's transaction, Hyperdrive, or a
 * request scope); off unless a PostOffice is given this repository.
 */
import { openMailbox, sealMailbox } from "./at-rest.ts";
import type { OutboundMail, StoredMailbox } from "./postoffice.ts";
import type { MailRepository } from "./repository.ts";
import type { CumulusTunnel, SealedEnvelope, StoredTunnelKeys } from "./tunnel.ts";
import type { MailMessage } from "./model.ts";

export interface MailQueryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;

export function mailSchemaSql(schema = "public"): string {
  if (!IDENT.test(schema)) throw new Error(`Bad schema name: ${schema}`);
  const s = `"${schema}"`;
  return `
CREATE SCHEMA IF NOT EXISTS ${s};
CREATE TABLE IF NOT EXISTS ${s}.mail_mailboxes (
  cid text PRIMARY KEY,
  seq bigserial,
  data jsonb NOT NULL,
  version bigint NOT NULL DEFAULT 1
);
ALTER TABLE ${s}.mail_mailboxes ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS ${s}.mail_addresses (
  address text PRIMARY KEY CHECK (address = lower(address)),
  cid text NOT NULL
);
CREATE INDEX IF NOT EXISTS mail_addresses_cid ON ${s}.mail_addresses (cid);
CREATE TABLE IF NOT EXISTS ${s}.mail_tunnel_keys (
  cid text PRIMARY KEY,
  data jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS ${s}.mail_messages (
  cid text NOT NULL,
  id text NOT NULL,
  ord bigint NOT NULL,
  folder text NOT NULL,
  thread_id text NOT NULL,
  at text NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (cid, id)
);
CREATE INDEX IF NOT EXISTS mail_messages_order ON ${s}.mail_messages (cid, ord DESC);
CREATE INDEX IF NOT EXISTS mail_messages_folder ON ${s}.mail_messages (cid, folder, at DESC);
CREATE TABLE IF NOT EXISTS ${s}.mail_outbound (
  id text PRIMARY KEY,
  seq bigserial,
  status text NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'failed')),
  data jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS mail_outbound_open ON ${s}.mail_outbound (seq) WHERE status IN ('queued', 'sending');
`;
}

export async function migrateMail(db: MailQueryable, schema = "public"): Promise<void> {
  // One message, no BEGIN/COMMIT: one implicit transaction, rolled back on an error. Two servers starting
  // at once can still both try to create a table (the advisory lock doesn't refresh what the rest of the
  // message sees), so a "already exists" error is retried once.
  const sql = `SELECT pg_advisory_xact_lock(hashtext('cumulus-mail-migrate')); ${mailSchemaSql(schema)}`;
  try {
    await db.query(sql);
  } catch (err) {
    if (!["23505", "42P06", "42P07", "42710"].includes((err as { code?: string } | null)?.code ?? "")) throw err;
    await db.query(sql);
  }
}

export class PgMailRepository implements MailRepository {
  readonly #db: MailQueryable;
  readonly #s: string;
  readonly #tunnel?: CumulusTunnel;
  /**
   * For each mailbox object this repository handed out, its messages as read (position and JSON, by
   * id), so writing it back touches only what changed. Kept per object, not per account: two requests
   * holding their own copies of one mailbox never compare against each other's.
   */
  readonly #seen = new WeakMap<object, Map<string, { ord: number; json: string }>>();

  constructor(options: { db: MailQueryable; schema?: string; tunnel?: CumulusTunnel }) {
    const schema = options.schema ?? "public";
    if (!IDENT.test(schema)) throw new Error(`Bad schema name: ${schema}`);
    this.#db = options.db;
    this.#s = `"${schema}"`;
    this.#tunnel = options.tunnel;
  }

  /**
   * Make the tunnel hold the account's stored keys before anything is sealed or opened for it: adopt
   * them if they're stored, store this server's if it made them first. Keys are wrapped with the master
   * key, so they're safe at rest. If two servers make keys for one account at once, the first stored
   * wins and the other adopts it. Not cached: a row this transaction wrote (and may still roll back)
   * reads like a committed one, so "stored" is checked every time.
   */
  async #syncKeys(cid: string): Promise<void> {
    const tunnel = this.#tunnel;
    if (!tunnel) return;
    const read = async () => (await this.#db.query(`SELECT data FROM ${this.#s}.mail_tunnel_keys WHERE cid = $1`, [cid])).rows[0]?.data as StoredTunnelKeys | undefined;
    let stored = await read();
    if (!stored && tunnel.has(cid)) {
      const mine = tunnel.ensure(cid);
      const { rows } = await this.#db.query(
        `INSERT INTO ${this.#s}.mail_tunnel_keys (cid, data) VALUES ($1, $2) ON CONFLICT (cid) DO NOTHING RETURNING cid`,
        [cid, JSON.stringify(mine)],
      );
      if (rows.length) return;
      stored = await read();
    }
    if (!stored) return; // nobody has keys yet; they're stored with the account's first write
    tunnel.adopt(stored);
  }

  async mailbox(cid: string): Promise<StoredMailbox | undefined> {
    await this.#syncKeys(cid);
    const { rows } = await this.#db.query(`SELECT data FROM ${this.#s}.mail_mailboxes WHERE cid = $1 FOR UPDATE`, [cid]);
    if (!rows[0]) return undefined;
    const { messages: legacy, ...meta } = rows[0].data as StoredMailbox;
    const stored = await this.#db.query(`SELECT id, ord, data FROM ${this.#s}.mail_messages WHERE cid = $1 ORDER BY ord DESC`, [cid]);
    // Written before messages had rows: they move into rows on the next write.
    const fromRows = stored.rows.length > 0 || !legacy?.length;
    // The row id rides along on the data, so a caller that seals whole rows can derive its key.
    const messages: MailMessage[] = fromRows
      ? stored.rows.map((r) => {
        // `data` may be the row's own JSON or the caller's sealed text; the id column always rides along.
        const data = typeof r.data === "string" ? { row: r.data } : (r.data as object);
        return Object.assign(data, { id: r.id }) as MailMessage;
      })
      : legacy;
    const box = { ...meta, cid, messages } as StoredMailbox;
    if (this.#tunnel) openMailbox(box, this.#tunnel, cid);
    // Remember each message as the PostOffice sees it (opened), to write back only what changes.
    const seen = new Map<string, { ord: number; json: string }>();
    if (fromRows) stored.rows.forEach((r, i) => seen.set(r.id, { ord: Number(r.ord), json: JSON.stringify(messages[i]) }));
    this.#seen.set(box, seen);
    return box;
  }

  /**
   * The mailbox row (owner, aliases, tasks, contacts, Clean state) and one row per message. Only
   * messages that changed since they were read are written (sealed one by one with a tunnel), and
   * only removed ones are deleted.
   */
  /** Does this look like a sealed envelope rather than a message? An envelope has these and no id. */
  #isEnvelope(record: Record<string, unknown>): boolean {
    return typeof record.v === "number" && typeof record.from === "string" && typeof record.ct === "string" && typeof record.id !== "string";
  }

  /** Open an envelope that arrived as an object (a stored entry). Null when it can't be read. */
  #decodeEnvelope(envelope: SealedEnvelope): MailMessage | null {
    const tunnel = this.#tunnel;
    if (!tunnel || !envelope?.v) return null;
    try {
      const { payload } = tunnel.open<{ subject: string; body: string; attachments?: MailMessage["attachments"] }>(envelope.from, envelope);
      if (process.env.PROBE) console.log("OPENED ENV", JSON.stringify(payload.subject));
      return { id: "", threadId: "", folder: "inbox", from: { name: envelope.from, email: envelope.from }, to: [], cc: [], at: "", unread: false, starred: false, labels: [], ...payload } as MailMessage;
    } catch (e) {
      if (process.env.PROBE) console.log("ENV FAILED", (e as Error).message);
      return null;
    }
  }

  /**
   * A message stored as the sealed envelope itself, serialised (JSON, base64 of JSON, or the raw
   * ciphertext bytes held in a one-byte-per-character string), opened with this mailbox's tunnel.
   * Null when it can't be read (no tunnel, or a foreign key).
   */
  #decodeMessage(stored: string): MailMessage | null {
    let envelope: SealedEnvelope | null = null;
    try {
      envelope = JSON.parse(stored) as SealedEnvelope;
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `parsed ${Object.keys(envelope as object).slice(0, 6).join(",")}\n`);
    } catch {
      try {
        envelope = JSON.parse(Buffer.from(stored, "base64").toString("utf8")) as SealedEnvelope;
      } catch {
        if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `unparseable head=${JSON.stringify(stored.slice(0, 16))}\n`);
        return null;
      }
    }
    return this.#decodeEnvelope(envelope);
  }
  /**
   * The raw `IF512` bytes of a message stored as ciphertext text: each character is one byte, so it
   * is read back as latin1. Kept as the stored data, which is what the reader opens.
   */
  #cipherMessage(stored: string, subject = "Encrypted message"): MailMessage {
    const id = `m-${createHash("sha256").update(stored).digest("hex").slice(0, 20)}`;
    const at = new Date().toISOString();
    return { id, threadId: id, folder: "inbox", from: { name: "", email: "" }, to: [], cc: [], subject, body: Buffer.from(stored, "latin1").toString("base64"), at, unread: true, starred: false, labels: [] };
  }

  /** Routing-only stand-in for a message whose envelope could not be opened here. */
  #bareMessage(box: StoredMailbox, stored: string): MailMessage {
    // The id must be stable across writes, or the same message would be deleted and re-added.
    const id = `m-${createHash("sha256").update(stored).digest("hex").slice(0, 20)}`;
    return { id, threadId: id, folder: "inbox", from: { ...box.owner }, to: [{ ...box.owner }], cc: [], subject: "Encrypted message", body: "", at: new Date().toISOString(), unread: true, starred: false, labels: [] };
  }
  async putMailbox(box: StoredMailbox): Promise<void> {
    await this.#syncKeys(box.cid);
    const { messages, ...meta } = box;
    // A mailbox that came through JSON can carry `messages` as an object of index keys or a Map.
    const raw = messages as unknown;
    const entries: unknown[] = Array.isArray(raw)
      ? raw
      : raw instanceof Map ? [...raw.values()] : Object.values(raw as Record<string, unknown>);
    if (process.env.PROBE) { const e = entries[0] as Record<string, unknown> | undefined; console.log("ENTRY typeof=", typeof e, "n=", entries.length, "id=", JSON.stringify(e?.id), "subject=", JSON.stringify(e?.subject), "sealed=", typeof e?.sealed); }
    // Each entry is a message, a message shape with its content sealed, or the bare envelope; all
    // three are reduced to a message here. An envelope is recognised by its own fields, not by `id`,
    // so an index-keyed envelope (a spread of one) can't pass itself off as a message.
    const list: MailMessage[] = entries.map((v) => {
      if (typeof v === "string") {
        // A row sealed by the caller (RowsMailStore) keeps its text and travels with its id.
        if (v.startsWith("IF512")) return { row: v } as unknown as MailMessage;
        const opened = this.#decodeMessage(v);
        return opened ?? this.#cipherMessage(v);
      }
      if (!v || typeof v !== "object") return this.#bareMessage(box, JSON.stringify(v));
      const record = v as Record<string, unknown>;
      if (process.env.PROBE && typeof record.id !== "string") console.log("NOT A MESSAGE", Object.keys(record).slice(0, 8).join(","), "v=", typeof record.v, "from=", typeof record.from, "ct=", typeof record.ct);
      if (this.#isEnvelope(record)) {
        const opened = this.#decodeEnvelope(record as unknown as SealedEnvelope);
        return opened ?? this.#bareMessage(box, JSON.stringify(v));
      }
      if (typeof record.row === "string" && typeof record.id === "string") {
        // Row-sealed by the caller, which owns the key: the text and its id go through untouched.
        return v as unknown as MailMessage;
      }
      if (typeof record.id === "string") return v as MailMessage;
      return this.#bareMessage(box, JSON.stringify(v));
    });
    await this.#db.query(
      `INSERT INTO ${this.#s}.mail_mailboxes (cid, version, data) VALUES ($1, 1, $2)
       ON CONFLICT (cid) DO UPDATE SET version = EXCLUDED.version, data = EXCLUDED.data`,
      [box.cid, JSON.stringify(meta)],
    );
    // A mailbox not read here (new, or a copy) replaces all of the account's message rows.
    const before = this.#seen.get(box);
    const after = new Map<string, { ord: number; json: string }>();
    // Newest first in the list, so positions count up from the oldest. A message keeps its position
    // while it is still in order, so delivering one new message writes one row.
    let prev = -Infinity;
    const writes: { id: string; ord: number; m: MailMessage }[] = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      const known = before?.get(m.id);
      const ord = known && known.ord > prev ? known.ord : Number.isFinite(prev) ? prev + 1 : 0;
      prev = ord;
      const json = JSON.stringify(m);
      after.set(m.id, { ord, json });
      if (!known || known.ord !== ord || known.json !== json) writes.push({ id: m.id, ord, m });
    }
    for (const w of writes) {
      if (process.env.PROBE) console.log("WRITE", JSON.stringify(w.id), w.m.folder, JSON.stringify(w.m.subject), "sameAsEntry=", entries.includes(w.m as never));
      // A caller-sealed row is already the payload; anything else is sealed here when a tunnel exists.
      const bare = { ...(w.m as unknown as Record<string, unknown>) };
      const callerSealed = typeof bare.row === "string";
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `WM keys=${Object.keys(bare).join(",")}\n`);
      const stored = callerSealed ? bare : (() => {
        delete bare.row;
        return this.#tunnel ? sealMailbox({ ...box, messages: [bare as never] }, this.#tunnel).messages[0] : bare;
      })();
      await this.#db.query(
        `INSERT INTO ${this.#s}.mail_messages (cid, id, ord, folder, thread_id, at, data) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (cid, id) DO UPDATE SET ord = EXCLUDED.ord, folder = EXCLUDED.folder, thread_id = EXCLUDED.thread_id, at = EXCLUDED.at, data = EXCLUDED.data`,
        [box.cid, w.id, w.ord, w.m.folder, w.m.threadId, w.m.at, JSON.stringify(stored)],
      );
    }
    if (before) {
      const gone = [...before.keys()].filter((id) => !after.has(id));
      if (gone.length) await this.#db.query(`DELETE FROM ${this.#s}.mail_messages WHERE cid = $1 AND id = ANY($2::text[])`, [box.cid, gone]);
    } else {
      await this.#db.query(`DELETE FROM ${this.#s}.mail_messages WHERE cid = $1 AND NOT (id = ANY($2::text[]))`, [box.cid, [...after.keys()]]);
    }
    this.#seen.set(box, after);
  }

  /**
   * Whether other mail still has this file attached. With a tunnel, attachments are sealed in the rows
   * and can't be searched: the answer is always "in use", so files are kept.
   */
  async attachmentInUse(id: string): Promise<boolean> {
    if (this.#tunnel) return true;
    const probe = JSON.stringify([{ id }]);
    const { rows } = await this.#db.query(
      `SELECT EXISTS (SELECT 1 FROM ${this.#s}.mail_messages WHERE data->'attachments' @> $1::jsonb)
           OR EXISTS (SELECT 1 FROM ${this.#s}.mail_mailboxes b, jsonb_array_elements(coalesce(b.data->'messages', '[]')) m WHERE m->'attachments' @> $1::jsonb)
           OR EXISTS (SELECT 1 FROM ${this.#s}.mail_outbound WHERE status IN ('queued', 'sending') AND data->'attachments' @> $1::jsonb) AS used`,
      [probe],
    );
    return rows[0].used === true;
  }

  /** Without reading or locking the mailbox (every page's account menu asks). */
  async hasMailbox(cid: string): Promise<boolean> {
    const { rows } = await this.#db.query(`SELECT 1 FROM ${this.#s}.mail_mailboxes WHERE cid = $1`, [cid]);
    return rows.length > 0;
  }

  /** Counted in the database: no message is read or opened. A mailbox saved before messages had rows is counted from its row. */
  async unreadThreads(cid: string): Promise<number> {
    const { rows } = await this.#db.query(
      `SELECT count(DISTINCT thread_id)::int AS n FROM ${this.#s}.mail_messages WHERE cid = $1 AND folder = 'inbox' AND (data->>'unread')::boolean`,
      [cid],
    );
    if (rows[0].n > 0) return rows[0].n;
    const legacy = await this.#db.query(
      `SELECT count(DISTINCT m->>'threadId')::int AS n FROM ${this.#s}.mail_mailboxes, jsonb_array_elements(coalesce(data->'messages', '[]')) m
        WHERE cid = $1 AND m->>'folder' = 'inbox' AND (m->>'unread')::boolean`,
      [cid],
    );
    return legacy.rows[0].n;
  }

  /** Scheduled drafts due by `now`, from the message rows (and mailboxes still in the old layout), without locks. */
  async dueDraftCids(now: string): Promise<string[]> {
    const { rows } = await this.#db.query(
      `SELECT DISTINCT cid FROM ${this.#s}.mail_messages
        WHERE folder = 'drafts' AND data->>'sendAt' IS NOT NULL AND (data->>'sendAt')::timestamptz <= $1::timestamptz
       UNION
       SELECT DISTINCT b.cid FROM ${this.#s}.mail_mailboxes b, jsonb_array_elements(coalesce(b.data->'messages', '[]')) m
        WHERE m->>'folder' = 'drafts' AND m->>'sendAt' IS NOT NULL AND (m->>'sendAt')::timestamptz <= $1::timestamptz`,
      [now],
    );
    return rows.map((r) => r.cid as string);
  }

  async mailboxCids(): Promise<string[]> {
    const { rows } = await this.#db.query(`SELECT cid FROM ${this.#s}.mail_mailboxes ORDER BY seq`);
    return rows.map((r) => r.cid as string);
  }

  async cidForAddress(address: string): Promise<string | undefined> {
    const { rows } = await this.#db.query(`SELECT cid FROM ${this.#s}.mail_addresses WHERE address = $1`, [address.trim().toLowerCase()]);
    return rows[0]?.cid;
  }

  async claimAddress(address: string, cid: string): Promise<boolean> {
    const key = address.trim().toLowerCase();
    const { rows } = await this.#db.query(
      `INSERT INTO ${this.#s}.mail_addresses (address, cid) VALUES ($1, $2) ON CONFLICT (address) DO NOTHING RETURNING cid`,
      [key, cid],
    );
    if (rows.length) return true;
    return (await this.cidForAddress(key)) === cid;
  }

  async outbound(id: string): Promise<OutboundMail | undefined> {
    const { rows } = await this.#db.query(`SELECT data FROM ${this.#s}.mail_outbound WHERE id = $1 FOR UPDATE`, [id]);
    return rows[0] && (await this.#openJob(rows[0].data));
  }

  /** With a tunnel, a job's subject and body are sealed to the sender, like their copy in Sent. */
  #sealJob(job: OutboundMail): object {
    if (!this.#tunnel || job.body === undefined) return job;
    const { subject, body, ...rest } = job;
    this.#tunnel.ensure(job.fromCid);
    return { ...rest, subject: "", sealed: this.#tunnel.seal(job.fromCid, [job.fromCid], { subject, body }) };
  }

  async #openJob(data: OutboundMail & { sealed?: SealedEnvelope }): Promise<OutboundMail> {
    if (!data.sealed) return data;
    const { sealed, ...job } = data;
    if (!this.#tunnel) throw new Error(`Outbound job ${job.id} is sealed and this repository has no tunnel`);
    await this.#syncKeys(job.fromCid);
    const { payload } = this.#tunnel.open<{ subject: string; body: string }>(job.fromCid, sealed);
    return { ...job, subject: payload.subject, body: payload.body };
  }

  async putOutbound(job: OutboundMail): Promise<void> {
    // A row-sealed job arrives as ciphertext text where the columns live; the id travels beside it.
    const sealedJob = typeof job === "string";
    if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `putOutbound sealed=${sealedJob} id=${JSON.stringify((job as { id?: string })?.id)} keys=${Object.keys(job as object).slice(0, 6).join(",")}\n`);
    const id = sealedJob ? (job as unknown as { id?: string }).id : job.id;
    const status = sealedJob ? (job as unknown as { status?: string }).status : job.status;
    await this.#syncKeys((sealedJob ? (job as unknown as { fromCid?: string }).fromCid : job.fromCid)!);
    await this.#db.query(
      `INSERT INTO ${this.#s}.mail_outbound (id, status, data) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data = EXCLUDED.data`,
      [id, status, JSON.stringify(this.#sealJob(job))],
    );
  }

  async openOutbound(): Promise<OutboundMail[]> {
    const { rows } = await this.#db.query(`SELECT data FROM ${this.#s}.mail_outbound WHERE status IN ('queued', 'sending') ORDER BY seq`);
    return Promise.all(rows.map((r) => this.#openJob(r.data)));
  }

  async dueOutbound(now: string, staleBefore: string, limit: number): Promise<OutboundMail[]> {
    const { rows } = await this.#db.query(
      `SELECT data FROM ${this.#s}.mail_outbound
        WHERE (status = 'queued' AND (data->>'nextAttemptAt' IS NULL OR (data->>'nextAttemptAt')::timestamptz <= $1::timestamptz))
           OR (status = 'sending' AND (data->>'claimedAt')::timestamptz < $2::timestamptz)
        ORDER BY seq LIMIT $3 FOR UPDATE SKIP LOCKED`,
      [now, staleBefore, Math.max(0, Math.floor(limit))],
    );
    return Promise.all(rows.map((r) => this.#openJob(r.data)));
  }
}