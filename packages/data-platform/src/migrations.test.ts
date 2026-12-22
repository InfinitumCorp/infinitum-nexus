import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);

test("migrations are numbered, ordered and idempotent", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(files.length >= 2);
  files.forEach((f, i) => assert.equal(f.slice(0, 4), String(i + 1).padStart(4, "0")));
  for (const f of files) {
    const sql = readFileSync(new URL(f, dir), "utf8");
    for (const line of sql.split("\n")) {
      if (/^\s*create\s+(table|index|unique index)\b/i.test(line)) {
        assert.match(line, /if not exists/i, `${f}: ${line.trim()}`);
      }
    }
  }
});
