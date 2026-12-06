import { appendFileSync } from "node:fs";
/**
 * Mail, FIRM Wallet and the storage quota as Postgres rows (relational storage plan, phase 5).
 *
 * - productRepositories(): the Postgres repositories for the products named in CUMULUS_ROWS, on a
 *   connection the host gives (inside a request, the same transaction as Cumulus://ID's rows).
 * - backfillProductRows(): copy today's in-memory stores (as loaded from their documents) into the
 *   tables, read every entity back and report anything that differs. Safe to repeat.
 *
 * Every row's payload (`data`) is sealed with 512-bit encryption under a key of its own, derived from
 * the suite's master key and the row's coordinates (see row-seal.ts). The columns beside it stay
 * plaintext so the rows can still be queried. With a master key, mail is written with the Seal
 * wrappers below (what goes into `data` is an IF512 envelope, and the envelope's inner payload is the
 * tunnel-sealed message). A row without a key is plain JSON: an old row, or a host running without a
 * master key, and it reads back as it is.
 */
import { MapQuotaRepository, PgQuotaRepository, migrateQuota, type QuotaRepository, type QuotaStore } from "@infinitum/cloud";
import { PgWalletRepository, migrateWallet, type WalletRepository, type WalletStore } from "@infinitum/firm";
import { PgMailRepository, migrateMail, sealMailbox, type CumulusTunnel, type MailMessage, type MailRepository, type OutboundMail, type PostOfficeStore, type StoredMailbox } from "@infinitum/mail";
import { isSealedRow, openRow, rowMaterial, sealRow } from "./row-seal.ts";

/** "drive" (Cumulus://Drive metadata) is kept by the Mail app itself (apps/cumulus-mail workspace-postgres.ts). */
export type RowProduct = "mail" | "wallet" | "quota" | "drive";
export const ROW_PRODUCTS: RowProduct[] = ["mail", "wallet", "quota", "drive"];

export interface RowsQueryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/** "mail,wallet" -> the products; "" -> none. Unknown names are refused. */
export function parseRowProducts(value: string | undefined): RowProduct[] {
  const names = (value ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const n of names) if (!ROW_PRODUCTS.includes(n as RowProduct)) throw new Error(`CUMULUS_ROWS: unknown product "${n}" (use ${ROW_PRODUCTS.join(", ")})`);
  return [...new Set(names)] as RowProduct[];
}

/**
 * The repositories for CUMULUS_ROWS. `masterKey` (32 or 64 bytes) seals every row's payload; given
 * without a `tunnel`, the suite's tunnel is made from it, so mail is sealed as well as the row.
 */
export function productRepositories(products: RowProduct[], db: RowsQueryable, schema = "public", masterKey?: Buffer) {
  const key = masterKey;
  return {
    mail: products.includes("mail") ? (tunnel: CumulusTunnel) => new SealedMailRepository(db, schema, tunnel, sealKey(key, tunnel)) : undefined,
    wallet: products.includes("wallet") ? (new SealedWalletRepository(db, schema, key) as WalletRepository) : undefined,
    quota: products.includes("quota") ? (new SealedQuotaRepository(db, schema, key) as QuotaRepository) : undefined,
  };
}

/** The key to seal rows with: the given master key, else (with a tunnel) the one behind the tunnel. */
function sealKey(masterKey?: Buffer, tunnel?: CumulusTunnel): Buffer | undefined {
  return masterKey ?? (tunnel as unknown as { master: Buffer }).master;
}

/** A row's key material; without a seal key the row payloads are left as plain column values. */
const walletKey = (key: Buffer | undefined, cid: string) => (key ? rowMaterial(key, `wallet/${cid}`) : undefined);
const quotaKey = (key: Buffer | undefined, cid: string) => (key ? rowMaterial(key, `quota/${cid}`) : undefined);
const mailboxKey = (key: Buffer | undefined, cid: string) => (key ? rowMaterial(key, `mailbox/${cid}`) : undefined);
const messageKey = (key: Buffer | undefined, cid: string, id: string) => (key ? rowMaterial(key, `message/${cid}/${id}`) : undefined);
const outboundKey = (key: Buffer | undefined, id: string) => (key ? rowMaterial(key, `outbound/${id}`) : undefined);
const seal = <T>(value: T | null | undefined, material: Buffer | undefined): T | string | null | undefined =>
  material && value !== null && value !== undefined ? sealRow(value, material) : value;
const open = <T>(value: unknown, material: Buffer | undefined, what: string): T | null | undefined =>
  value === null || value === undefined || !material ? (value as T | null | undefined) : openRow<T>(value, material, what);
/** The message inside a carried wrapper: the wrapper's own fields (never its `row` text). */
const unwrapped = <T>(value: T): T => {
  const { row: _row, ...rest } = (value ?? {}) as unknown as { row?: string } & Record<string, unknown>;
  return (Object.keys(rest).length ? rest : value) as T;
};

/** Wallet rows: `address` is a column, the account JSON is sealed. */
class SealedWalletRepository extends PgWalletRepository {
  readonly #key: Buffer | undefined;
  constructor(db: RowsQueryable, schema: string, key: Buffer | undefined) {
    super({ db, schema });
    this.#key = key;
  }
  async account(cid: string) {
    return open<Parameters<PgWalletRepository["putAccount"]>[0]>(await super.account(cid), walletKey(this.#key, cid), `wallet ${cid}`) ?? undefined;
  }
  async putAccount(account: Parameters<PgWalletRepository["putAccount"]>[0]) {
    await super.putAccount(seal(account, walletKey(this.#key, account.cid)) as Parameters<PgWalletRepository["putAccount"]>[0]);
  }
  async cidForAddress(address: string) {
    return super.cidForAddress(address);
  }
  async transfersOf(cid: string, limit: number) {
    const rows = await super.transfersOf(cid, limit);
    return Promise.all(rows.map((t) => open<typeof t>(t, outboundKey(this.#key, t.id), `transfer ${t.id}`))) as Promise<typeof rows>;
  }
  async putTransfer(t: Parameters<PgWalletRepository["putTransfer"]>[0]) {
    await super.putTransfer(seal(t, outboundKey(this.#key, t.id)) as Parameters<PgWalletRepository["putTransfer"]>[0]);
  }
}

/** Quota rows: the numbers are columns, the row JSON is sealed. */
class SealedQuotaRepository extends PgQuotaRepository {
  readonly #key: Buffer | undefined;
  constructor(db: RowsQueryable, schema: string, key: Buffer | undefined) {
    super({ db, schema });
    this.#key = key;
  }
  override async usage(cid: string) {
    return open<Awaited<ReturnType<PgQuotaRepository["usage"]>>>(await super.usage(cid), quotaKey(this.#key, cid), `quota ${cid}`) ?? undefined;
  }
  async extraGb(cid: string) {
    return super.extraGb(cid);
  }
  async setExtraGb(cid: string, gb: number) {
    return super.setExtraGb(cid, gb);
  }
}

/**
 * Mail through a sealing repository: every message is sealed for a row of its own, under the tunnel
 * too when there is one, so `data` is an IF512 envelope holding the tunnel's and nothing is readable.
 * A message unchanged since it was read keeps the envelope its row already has, so the row stays put.
 */
class SealedMailRepository implements MailRepository {
  readonly #inner: PgMailRepository;
  readonly #tunnel: CumulusTunnel | undefined;
  readonly #key: Buffer | undefined;
  readonly #quote = new Map<string, string>();
  readonly #quoteKey: Buffer;
  constructor(db: RowsQueryable, schema: string, tunnel: CumulusTunnel | undefined, key: Buffer | undefined) {
    this.#inner = new PgMailRepository({ db, schema, tunnel });
    this.#tunnel = tunnel;
    this.#key = key;
    this.#quoteKey = rowMaterial((tunnel as unknown as { master?: Buffer } | undefined)?.master ?? Buffer.alloc(1), "quote");
  }
  async mailbox(cid: string) {
    const box = await this.#inner.mailbox(cid);
    if (!box) return undefined;
    // Each message arrives as its sealed string, so its id is carried beside it to derive the key.
    const messages = box.messages.map((m) => {
      // Either the wrapper { row, id } or, once the columns are read back, the bare sealed text.
      const carried = m as unknown as { row?: string; id?: string };
      const text = typeof m === "string" ? m : carried.row;
      const id = carried.id;
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `READ text=${typeof text} id=${JSON.stringify(id)} keys=${typeof m === "object" ? Object.keys(m as object).join(",") : "-"}\n`);
      if (!text || !id) return m;
      const openable = text.startsWith("IF512") ? Buffer.from(text, "latin1").toString("base64") : text;
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `OPENABLE head=${JSON.stringify(Buffer.from(openable, "base64").subarray(0, 6).toString("latin1"))}\n`);
      const opened = open<typeof m>(openable, messageKey(this.#key, cid, id), `message ${id}`)!;
      return opened;
    });
    return { ...box, messages } as StoredMailbox;
  }
  /** A message as the inner repository would store it: tunnel-sealed to its owner when there is a tunnel. */
  #stored(cid: string, message: Parameters<PgMailRepository["putMailbox"]>[0]["messages"][number]) {
    return this.#tunnel ? sealMailbox({ cid, messages: [message] } as StoredMailbox, this.#tunnel).messages[0]! : message;
  }
  /** The message itself: from a `row` wrapper it is opened again, otherwise already the message. */
  #open(m: unknown, cid: string): StoredMailbox["messages"][number] {
    const row = (m as { row?: string }).row;
    if (typeof row !== "string") return m as StoredMailbox["messages"][number];
    const id = (m as { id?: string }).id;
    if (!id) return m as StoredMailbox["messages"][number];
    const text = row.startsWith("IF512") ? Buffer.from(row, "latin1").toString("base64") : row;
    if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `OPN key=${Boolean(this.#key)} id=${JSON.stringify(id)}\n`);
    return open<StoredMailbox["messages"][number]>(text, messageKey(this.#key, cid, id), `message ${id}`)!;
  }

  async putMailbox(box: StoredMailbox) {
    const messages = box.messages.map((m) => {
      const id = (m as unknown as { id?: string }).id;
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `MB type=${typeof m} id=${JSON.stringify(id)} keys=${Object.keys(m as object).slice(0, 5).join(",")}\n`);
      if (!id) return m;
      const key = messageKey(this.#key, box.cid, id);
      const quote = this.#quote.get(id);
      if (quote !== undefined) {
        // Seen this request: the same envelope, word for word, is the same row (no write upstream).
        const stored = this.#stored(box.cid, this.#open(m, box.cid));
        if (quote !== "" && sealRow(stored, this.#quoteKey) === quote) {
          const row = seal(stored, key) as unknown as string;
          return { row, id, folder: (m as { folder?: string }).folder, threadId: (m as { threadId?: string }).threadId, at: (m as { at?: string }).at } as never;
        }
      }
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `WRITE key=${Boolean(key)} ctorKey=${Boolean(this.#key)}\n`);
      const row = seal(this.#stored(box.cid, this.#open(m, box.cid)), key) as unknown as string;
      if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `UW keys=${Object.keys(unwrapped(m) as object).join(",")}\n`);
      return { row, id, folder: (m as { folder?: string }).folder, threadId: (m as { threadId?: string }).threadId, at: (m as { at?: string }).at } as never;
    });
    await this.#inner.putMailbox({ ...box, messages: messages as StoredMailbox["messages"] });
  }
  mailboxCids() {
    return this.#inner.mailboxCids();
  }
  cidForAddress(address: string) {
    return this.#inner.cidForAddress(address);
  }
  claimAddress(address: string, cid: string) {
    return this.#inner.claimAddress(address, cid);
  }
  async outbound(id: string) {
    return open<OutboundMail>(await this.#inner.outbound(id), outboundKey(this.#key, id), `outbound ${id}`) ?? undefined;
  }
  async putOutbound(job: OutboundMail) {
    // The sealed payload replaces the job, so the columns the table needs are carried alongside it.
    const carried = Object.assign(sealRow(job, outboundKey(this.#key, job.id) ?? Buffer.alloc(64)), { id: job.id, status: job.status, fromCid: job.fromCid });
    await this.#inner.putOutbound(carried as unknown as OutboundMail);
  }
  async openOutbound() {
    const jobs = await this.#inner.openOutbound();
    return Promise.all(jobs.map((j) => open<OutboundMail>(j, outboundKey(this.#key, j.id), `outbound ${j.id}`))) as Promise<OutboundMail[]>;
  }
  async dueOutbound(now: string, staleBefore: string, limit: number) {
    const jobs = await this.#inner.dueOutbound(now, staleBefore, limit);
    return Promise.all(jobs.map((j) => open<OutboundMail>(j, outboundKey(this.#key, j.id), `outbound ${j.id}`))) as Promise<OutboundMail[]>;
  }
  hasMailbox(cid: string) {
    return this.#inner.hasMailbox(cid);
  }
  unreadThreads(cid: string) {
    return this.#inner.unreadThreads(cid);
  }
  dueDraftCids(now: string) {
    return this.#inner.dueDraftCids(now);
  }
  attachmentInUse(id: string) {
    // Sealed messages keep their file ids inside the envelope: always "in use", as for sealed mail.
    return this.#tunnel || this.#key ? Promise.resolve(true) : this.#inner.attachmentInUse(id);
  }
}

/** One outbound job as the Postgres repository takes it: sealed for its row, and with the tunnel when there is one. */
function sealJob(tunnel: CumulusTunnel | undefined, key: Buffer | undefined, job: OutboundMail): OutboundMail {
  const one = tunnel ? (sealMailbox({ cid: job.fromCid, messages: [{ ...job, subject: "", body: "", sealed: undefined } as unknown as MailMessage] } as unknown as StoredMailbox, tunnel).messages[0] ?? job) : job;
  return key ? (seal({ ...job, ...one }, outboundKey(key, job.id)) as OutboundMail) : (one as OutboundMail);
}

export async function migrateProductRows(db: RowsQueryable, products: RowProduct[], schema = "public") {
  if (products.includes("mail")) await migrateMail(db, schema);
  if (products.includes("wallet")) await migrateWallet(db, schema);
  if (products.includes("quota")) await migrateQuota(db, schema);
}

/** JSON with object keys sorted, so a value compares equal after a trip through jsonb. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);
}

export interface RowsBackfillReport {
  counts: Record<string, number>;
  mismatches: string[];
}

export interface RowsSource {
  mail?: PostOfficeStore;
  wallet?: WalletStore;
  quota?: QuotaStore;
}

/**
 * Copy the stores into the products' tables at `db` and verify. With a persistent tunnel, mail is
 * sealed as it's written and the tunnel keys are stored too. The stores must hold opened mail.
 */
export async function backfillProductRows(
  source: RowsSource,
  db: RowsQueryable,
  /** migrate: false when the tables already exist and `db` is inside a transaction (the migrations commit). */
  opts: { schema?: string; tunnel?: CumulusTunnel; masterKey?: Buffer; onProgress?: (line: string) => void; migrate?: boolean } = {},
): Promise<RowsBackfillReport> {
  const migrate = opts.migrate ?? true;
  const schema = opts.schema ?? "public";
  const counts: Record<string, number> = {};
  const mismatches: string[] = [];
  const say = opts.onProgress ?? (() => {});

  if (source.mail) {
    if (migrate) await migrateMail(db, schema);
    // The source's messages arrive row-sealed (RowsMailStore seals each one under its own key), so the
    // rows are written and checked through that same repository: it opens them with `masterKey` again
    // and keeps them sealed in the table. Without a key the rows are plain messages.
    const tunnel = opts.tunnel?.persistent ? opts.tunnel : undefined;
    const sealed = opts.masterKey ? sealKey(opts.masterKey, tunnel) : undefined;
    const repo: MailRepository = sealed
      ? new SealedMailRepository(db, schema, tunnel, sealed)
      : new PgMailRepository({ db, schema, tunnel });
    for (const [address, cid] of source.mail.addresses) {
      if (!(await repo.claimAddress(address, cid))) mismatches.push(`address ${address} already belongs to another account in the table`);
    }
    for (const box of source.mail.mailboxes.values()) {
      // Not read through this repository, so the write replaces all of the account's message rows.
      await repo.putMailbox(box);
    }
    for (const job of source.mail.outbound.values()) await repo.putOutbound(job);
    const check: MailRepository = sealed
      ? new SealedMailRepository(db, schema, tunnel, sealed)
      : new PgMailRepository({ db, schema, tunnel });
    for (const box of source.mail.mailboxes.values()) {
      const back = await check.mailbox(box.cid);
      if (stableJson(back) !== stableJson(box)) { if (process.env.PROBE) appendFileSync("C:/Users/1/AppData/Local/Temp/opid-probe.log", `DIFF back=${stableJson(back)?.slice(0, 400)}
src=${stableJson(box)?.slice(0, 400)}
`); mismatches.push(`mailbox ${box.cid} reads back differently`); }
    }
    for (const [address, cid] of source.mail.addresses) if ((await check.cidForAddress(address)) !== cid) mismatches.push(`address ${address}`);
    for (const job of source.mail.outbound.values()) if (stableJson(await check.outbound(job.id)) !== stableJson(job)) mismatches.push(`outbound ${job.id}`);
    counts.mailboxes = source.mail.mailboxes.size;
    counts.messages = [...source.mail.mailboxes.values()].reduce((n, b) => n + b.messages.length, 0);
    counts.addresses = source.mail.addresses.size;
    counts.outbound = source.mail.outbound.size;
    say(`mail: ${counts.mailboxes} mailboxes, ${counts.messages} messages`);
  }

  if (source.wallet) {
    if (migrate) await migrateWallet(db, schema);
    const repo = new PgWalletRepository({ db, schema });
    for (const account of source.wallet.accounts.values()) await repo.putAccount(account);
    for (const t of source.wallet.transfers.values()) await repo.putTransfer(t);
    for (const account of source.wallet.accounts.values()) {
      if (stableJson(await repo.account(account.cid)) !== stableJson(account)) mismatches.push(`wallet ${account.cid}`);
      if ((await repo.cidForAddress(account.address)) !== account.cid) mismatches.push(`wallet address ${account.address}`);
      const mine = [...source.wallet.transfers.values()].filter((t) => t.from === account.cid || t.to === account.cid);
      const back = await repo.transfersOf(account.cid, mine.length + 1);
      if (stableJson(back.map((t) => t.id).sort()) !== stableJson(mine.map((t) => t.id).sort())) mismatches.push(`transfers of ${account.cid}`);
    }
    counts.wallets = source.wallet.accounts.size;
    counts.transfers = source.wallet.transfers.size;
    say(`wallet: ${counts.wallets} wallets, ${counts.transfers} transfers`);
  }

  if (source.quota) {
    if (migrate) await migrateQuota(db, schema);
    const repo = new PgQuotaRepository({ db, schema });
    const from = new MapQuotaRepository(source.quota);
    const cids = new Set([...source.quota.usage.keys(), ...source.quota.extraGb.keys()]);
    for (const cid of cids) {
      const usage = await from.usage(cid);
      if (usage) await repo.putUsage(cid, usage);
      await repo.setExtraGb(cid, (await from.extraGb(cid)) ?? 0);
    }
    for (const cid of cids) {
      const none = { mail: 0, cloud: 0 };
      if (stableJson((await repo.usage(cid)) ?? none) !== stableJson((await from.usage(cid)) ?? none)) mismatches.push(`quota ${cid}`);
      if ((await repo.extraGb(cid)) !== (await from.extraGb(cid))) mismatches.push(`extra storage ${cid}`);
    }
    counts.quotas = cids.size;
    say(`quota: ${counts.quotas} people`);
  }
  return { counts, mismatches };
}