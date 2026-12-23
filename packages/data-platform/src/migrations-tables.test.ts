import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f: string) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8");

test("migration 0001 defines the core ontology tables", () => {
  const sql = read("0001_ontology_policy.sql");
  for (const t of ["policy_records", "opt_ins", "ontology_objects", "ontology_links", "deletion_log"]) {
    assert.match(sql, new RegExp(`create table if not exists ${t}\\b`, "i"), t);
  }
});

test("migration 0002 defines ontology_state and no table is created twice", () => {
  assert.match(read("0002_ontology_state.sql"), /create table if not exists ontology_state\b/i);
  const names = ["0001_ontology_policy.sql", "0002_ontology_state.sql"]
    .flatMap((f) => [...read(f).matchAll(/create table if not exists (\w+)/gi)].map((m) => m[1].toLowerCase()));
  assert.equal(new Set(names).size, names.length);
});
