// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PgObjectStore, type Queryable } from "./postgres.ts";
import { PreconditionFailed } from "./storage.ts";
import { ActionAuditLog, ActionAuditStore } from "./ontology-actions.ts";

/** Emulates the ontology_state table for the statements PgObjectStore issues. */
function fakeStateDb() {
  const rows = new Map<string, { body: Buffer; etag: string }>();
  const log: string[] = [];
  const db: Queryable = {
    async query(text, p = []) {
      const tag = /^-- (\S+)/.exec(text)?.[1] ?? "";
      log.push(tag);
      const key = String(p[0]);
      switch (tag) {
        case "state.get": {
          const r = rows.get(key);
          return { rows: r ? [{ body: r.body, etag: r.etag }] : [] };
        }
        case "state.insert":
          if (rows.has(key)) return { rows: [], rowCount: 0 };
          rows.set(key, { body: p[1] as Buffer, etag: String(p[2]) });
          return { rows: [], rowCount: 1 };
        case "state.update": {
          const r = rows.get(key);
          if (!r || r.etag !== p[3]) return { rows: [], rowCount: 0 };
          rows.set(key, { body: p[1] as Buffer, etag: String(p[2]) });
          return { rows: [], rowCount: 1 };
        }
        case "state.upsert":
          rows.set(key, { body: p[1] as Buffer, etag: String(p[2]) });
          return { rows: [], rowCount: 1 };
        case "state.delete":
          rows.delete(key);
          return { rows: [], rowCount: 1 };
        case "state.list":
          return { rows: [...rows.keys()].filter((k) => k.startsWith(String(p[0]).slice(0, -1))).sort().map((k) => ({ key: k })) };
        default:
          throw new Error(`unexpected statement ${tag}`);
      }
    },
  };
  return { db, rows, log };
}

const enc = (s: string) => new TextEncoder().encode(s);

test("PgObjectStore: round trip, list, delete and compare-and-swap", async () => {
  const { db } = fakeStateDb();
  const s = new PgObjectStore(db);
  assert.equal(await s.get("ontology/a.json"), undefined);
  await s.putIf("ontology/a.json", enc("v1"), null);
  await assert.rejects(s.putIf("ontology/a.json", enc("other"), null), PreconditionFailed);
  const first = await s.getWithEtag("ontology/a.json");
  assert.equal(new TextDecoder().decode(first!.bytes), "v1");
  await s.putIf("ontology/a.json", enc("v2"), first!.etag);
  // A stale etag loses.
  await assert.rejects(s.putIf("ontology/a.json", enc("v3"), first!.etag), PreconditionFailed);
  await s.put("ontology/b.json", enc("b"));
  assert.deepEqual(await s.list("ontology/"), ["ontology/a.json", "ontology/b.json"]);
  await s.delete("ontology/b.json");
  assert.deepEqual(await s.list("ontology/"), ["ontology/a.json"]);
});

test("PgObjectStore refuses unsafe keys before any SQL runs", async () => {
  const { db, log } = fakeStateDb();
  const s = new PgObjectStore(db);
  await assert.rejects(s.get("../etc/passwd"), /invalid object key/);
  await assert.rejects(s.put("a//b", enc("x")), /invalid object key/);
  assert.equal(log.length, 0);
});

test("the audit store persists through Postgres and a fresh process reloads it", async () => {
  const { db } = fakeStateDb();
  const store = new ActionAuditStore(new PgObjectStore(db));
  assert.equal((await store.load()).length, 0);
  const log = new ActionAuditLog();
  await store.save(log);
  const again = await new ActionAuditStore(new PgObjectStore(db)).load();
  assert.deepEqual(again.toJSON(), log.toJSON());
});

test("migration 0002 creates the ontology_state table with RLS and a key check", () => {
  const sql = readFileSync(new URL("../migrations/0002_ontology_state.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS ontology_state/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CHECK \(key ~/);
});
