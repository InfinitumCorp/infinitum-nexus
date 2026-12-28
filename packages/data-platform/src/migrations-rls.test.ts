import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../migrations/", import.meta.url);
const all = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
  .map((f) => readFileSync(new URL(f, dir), "utf8")).join("\n");

test("every table created by the migrations has row-level security enabled", () => {
  const tables = [...all.matchAll(/create table if not exists (\w+)/gi)].map((m) => m[1]);
  assert.ok(tables.length >= 7);
  for (const t of tables) {
    assert.match(all, new RegExp(`alter table ${t}\\s+enable row level security`, "i"), t);
  }
});

test("ontology_links reads are tenant scoped", () => {
  assert.match(all, /create policy ontology_links_read on ontology_links for select using \(\s*tenant_id = current_setting\('app\.tenant_id', true\)/i);
});
