import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultRegistry } from "./ontology-registry.ts";
import { defaultMetrics } from "./ontology-metrics.ts";

test("defaultMetrics is deterministic and every metric has a unique name and version >= 1", () => {
  const a = defaultMetrics(defaultRegistry());
  const b = defaultMetrics(defaultRegistry());
  const names = a.metrics().map((m) => m.name);
  assert.ok(names.length > 0);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(names, b.metrics().map((m) => m.name));
  for (const m of a.metrics()) assert.ok(m.version >= 1);
});
