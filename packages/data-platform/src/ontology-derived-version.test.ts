// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultRegistry } from "./ontology-registry.ts";
import { MetricRegistry } from "./ontology-metrics.ts";

const mk = () => {
  let t = Date.parse("2026-12-23T10:00:00Z");
  const clock = () => new Date((t += 1000));
  return new MetricRegistry(defaultRegistry({ clock }), { clock });
};

const spec = (lit: number) => ({
  object_type: "File" as const,
  name: "size_unit",
  description: "Scaled size.",
  expr: { op: "div" as const, args: [{ prop: "size_bytes" }, { lit }] as [{ prop: string }, { lit: number }] },
});

test("derived attributes: identical redefinition is a no-op, changed one bumps version", () => {
  const r = mk();
  const v1 = r.defineDerived(spec(1024));
  assert.equal(v1.version, 1);
  const again = r.defineDerived(spec(1024));
  assert.equal(again.version, 1);
  assert.equal(again.updated_at, v1.updated_at);
  const v2 = r.defineDerived(spec(2048));
  assert.equal(v2.version, 2);
  assert.equal(v2.registered_at, v1.registered_at);
  assert.equal(r.derived("File", "size_unit")?.version, 2);
});

test("derived attribute division by zero evaluates to null", () => {
  const r = mk();
  r.defineDerived(spec(0));
  const o = { type: "File", id: "f", tenant_id: "t1", readers: [], owner: "u", classification: "internal", properties: { size_bytes: 10 }, source_events: [], updated_at: "2026-12-23T10:00:00Z" } as never;
  assert.equal(r.valueOf(o, "size_unit"), null);
});
