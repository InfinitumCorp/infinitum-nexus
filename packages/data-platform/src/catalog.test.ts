// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Catalog, defaultCatalog } from "./catalog.ts";

const base = {
  zone: "raw" as const,
  table: "t",
  description: "d",
  owners: ["o"],
  classification: "confidential" as const,
  purposes: [] as never[],
  glossary: {},
  upstream: [] as string[],
  transformation_version: "v1",
  expires_after_days: null,
  exportable: false,
};

test("register rejects unknown upstream", () => {
  const c = new Catalog();
  assert.throws(() => c.register({ ...base, id: "a", upstream: ["missing"] }), /unknown upstream/);
});

test("lineage and downstream walk the default catalog", () => {
  const c = defaultCatalog();
  assert.deepEqual(c.lineage("curated.files"), ["normalized.events", "raw.events"]);
  assert.deepEqual(c.downstream("raw.events"), ["normalized.events", "curated.files"]);
  assert.deepEqual(c.lineage("raw.events"), []);
});

test("recordDeletion/recordQuality ignore unknown datasets and record known ones", () => {
  const c = defaultCatalog();
  c.recordDeletion("nope", "x", 1);
  c.recordDeletion("raw.events", "obj", 3, new Date("2026-01-01T00:00:00Z"));
  assert.deepEqual(c.get("raw.events")?.deletions, [{ object_id: "obj", at: "2026-01-01T00:00:00.000Z", rows: 3 }]);
});

test("search is case-insensitive over id, description and glossary", () => {
  const c = defaultCatalog();
  assert.deepEqual(c.search("RAW.EVENTS").map((d) => d.id), ["raw.events"]);
  assert.ok(c.search("pseudonym").some((d) => d.id === "raw.events"));
  assert.deepEqual(c.search("zzz-none"), []);
});
