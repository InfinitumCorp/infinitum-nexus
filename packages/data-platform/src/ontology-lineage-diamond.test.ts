// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LineageError, LineageGraph } from "./ontology-lineage.ts";

function diamond(): LineageGraph {
  const g = new LineageGraph();
  const a = g.addNode({ kind: "source", name: "a" }).id;
  const b = g.addNode({ kind: "dataset", name: "b" }).id;
  const c = g.addNode({ kind: "dataset", name: "c" }).id;
  const d = g.addNode({ kind: "consumer", name: "d" }).id;
  g.addEdge({ from: a, to: b });
  g.addEdge({ from: a, to: c });
  g.addEdge({ from: b, to: d });
  g.addEdge({ from: c, to: d });
  return g;
}

test("impact lists a node reachable by two paths exactly once, at its shortest depth", () => {
  const g = diamond();
  const r = g.impact("source:a");
  const ids = r.entries.map((e) => e.node.id);
  assert.equal(ids.filter((i) => i === "consumer:d").length, 1);
  assert.equal(r.entries.find((e) => e.node.id === "consumer:d")!.depth, 2);
  assert.deepEqual(r.consumers, ["consumer:d"]);
});

test("cycles are rejected at write time; max_depth is bounded", () => {
  const g = diamond();
  g.addEdge({ from: "dataset:b", to: "dataset:c" });
  assert.throws(() => g.addEdge({ from: "dataset:c", to: "dataset:b" }), /would create a cycle/);
  assert.throws(() => g.downstream("source:a", { max_depth: 0 }), LineageError);
  assert.equal(g.downstream("source:a", { max_depth: 1 }).length, 2);
});
