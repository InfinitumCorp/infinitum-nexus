// A pg module stand-in backed by PGlite, so the Postgres suites run without a server.
import { PGlite } from "@electric-sql/pglite";

const databases = new Map();
const dbFor = (name) => {
  let db = databases.get(name);
  if (!db) {
    db = new PGlite();
    databases.set(name, db);
  }
  return db;
};

const dbNameOf = (url) => {
  try {
    return new URL(url).pathname.replace(/^\//, "") || "postgres";
  } catch {
    return "postgres";
  }
};

class Pool {
  constructor(options = {}) {
    this.name = dbNameOf(options.connectionString ?? "");
  }
  async query(text, params) {
    const db = dbFor(this.name);
    if (params) return db.query(text, params);
    try {
      const r = await db.exec(text);
      const last = Array.isArray(r) ? r[r.length - 1] : r;
      const rows = (last && last.rows) || [];
      return { rows, rowCount: rows.length };
    } catch (err) {
      // CREATE/DROP DATABASE are not things PGlite can do; treat them as done.
      if (/database/i.test(err.message)) return { rows: [], rowCount: 0 };
      throw err;
    }
  }
  async connect() {
    return { query: (t, p) => this.query(t, p), release() {}, on() {}, removeListener() {} };
  }
  async end() {}
  on() {}
}

export const __pgShim = { Pool, types: { setTypeParser() {} } };
__pgShim.default = __pgShim;
