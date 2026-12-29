// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Catalog, defaultCatalog } from "./catalog.ts";

const base = {
  zone: "raw" as const,
  table: "t",
  description: "Base Dataset",
  owners: ["o"],
  classification: "internal" as const,
  purposes: [],
  glossary: { Widget: "A Thing" },
  upstream: [] as string[],
  transformation_version: "v1",
  expires_after_days: null,
  exportable: false,
};

function chain(): Catalog {
  const c = new Catalog();
  c.register({ ...base, id: "a" });
  c.register({ ...base, id: "b", upstream: ["a"] });
  c.register({ ...base, id: "c", upstream: ["b"] });
  c.register({ ...base, id: "d", upstream: ["a", "c"] });
  return c;
}

test("register rejects unknown upstream and starts with no deletions", () => {
  const c = new Catalog();
  assert.throws(() => c.register({ ...base, id: "x", upstream: ["nope"] }), /unknown upstream dataset nope/);
  const d = c.register({ ...base, id: "x" });
  assert.deepEqual(d.deletions, []);
  assert.equal(d.quality, undefined);
  assert.equal(c.get("x"), d);
  assert.equal(c.get("missing"), undefined);
});

test("lineage lists all ancestors once, nearest first; downstream lists descendants once", () => {
  const c = chain();
  assert.deepEqual(c.lineage("a"), []);
  assert.deepEqual(c.lineage("d"), ["a", "c", "b"]);
  assert.deepEqual(c.downstream("a").sort(), ["b", "c", "d"]);
  assert.deepEqual(c.downstream("d"), []);
  assert.deepEqual(c.lineage("unknown"), []);
});

test("recordDeletion appends, ignores unknown ids; recordQuality stores report", () => {
  const c = chain();
  c.recordDeletion("a", "obj1", 3, new Date("2026-01-02T03:04:05Z"));
  c.recordDeletion("a", "obj2", 1, new Date("2026-01-03T00:00:00Z"));
  c.recordDeletion("nope", "obj", 1);
  assert.deepEqual(c.get("a")!.deletions, [
    { object_id: "obj1", at: "2026-01-02T03:04:05.000Z", rows: 3 },
    { object_id: "obj2", at: "2026-01-03T00:00:00.000Z", rows: 1 },
  ]);
  const report = { ok: false } as never;
  c.recordQuality("a", report);
  c.recordQuality("nope", report);
  assert.equal(c.get("a")!.quality, report);
  assert.equal(c.list().length, 4);
});

test("search matches id, description and glossary case-insensitively", () => {
  const c = chain();
  assert.equal(c.search("base dataset").length, 4);
  assert.equal(c.search("WIDGET").length, 4);
  assert.equal(c.search("a thing").length, 4);
  assert.deepEqual(c.search("zzz"), []);
  assert.deepEqual(c.search("b").map((d) => d.id).includes("b"), true);
});

test("defaultCatalog is internally consistent", () => {
  const c = defaultCatalog();
  assert.ok(c.list().length > 0);
  for (const d of c.list()) for (const up of d.upstream) assert.ok(c.get(up), `${d.id} -> ${up}`);
});
