import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);

test("every migration table declares a primary key", () => {
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql"))) {
    const sql = readFileSync(new URL(f, dir), "utf8");
    const blocks = sql.split(/create\s+table\s+if\s+not\s+exists\s+/i).slice(1);
    for (const b of blocks) {
      const name = b.split(/\s|\(/)[0];
      const body = b.slice(0, b.indexOf(");"));
      assert.match(body, /primary\s+key/i, `${f}: ${name} lacks PRIMARY KEY`);
    }
  }
});
