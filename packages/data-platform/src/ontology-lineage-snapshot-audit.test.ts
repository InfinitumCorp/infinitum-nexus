// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { LineageError, LineageGraph } from "./ontology-lineage.ts";

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}
const resign = (s: Record<string, unknown>) => {
  const { checksum: _c, ...body } = s;
  return { ...body, checksum: createHash("sha256").update(canonical(body)).digest("hex") };
};

test("fromJSON rejects a correctly-signed snapshot whose audit log has a gap or an edge to an unknown node", () => {
  const g = new LineageGraph();
  g.addNode({ kind: "dataset", name: "a" });
  g.addNode({ kind: "dataset", name: "b" });
  g.addEdge({ from: "dataset:a", to: "dataset:b" });
  const snap = JSON.parse(JSON.stringify(g.toJSON())) as Record<string, any>;
  assert.doesNotThrow(() => LineageGraph.fromJSON(resign(snap)));

  const gap = structuredClone(snap);
  gap.audit[1].seq = 99;
  assert.throws(() => LineageGraph.fromJSON(resign(gap)), /not contiguous/);

  const dangling = structuredClone(snap);
  dangling.edges[0].to = "dataset:zzz";
  assert.throws(() => LineageGraph.fromJSON(resign(dangling)), LineageError);
});
