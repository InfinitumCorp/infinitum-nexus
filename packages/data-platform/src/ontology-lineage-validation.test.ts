import { test } from "node:test";
import assert from "node:assert/strict";
import { LineageGraph, LineageError } from "./ontology-lineage.ts";

test("addNode rejects bad kind, bad name, missing parent and parent on containers", () => {
  const g = new LineageGraph();
  assert.throws(() => g.addNode({ kind: "bogus" as never, name: "x" }), LineageError);
  assert.throws(() => g.addNode({ kind: "source", name: "bad name!" }), /invalid name/);
  assert.throws(() => g.addNode({ kind: "column", name: "c" }), /needs a parent dataset/);
  assert.throws(() => g.addNode({ kind: "column", name: "c", parent: "dataset:nope" }), /unknown parent/);
  g.addNode({ kind: "source", name: "s" });
  assert.throws(() => g.addNode({ kind: "column", name: "c", parent: "source:s" }), /must belong to a dataset/);
  assert.throws(() => g.addNode({ kind: "dataset", name: "d", parent: "source:s" }), /cannot have a parent/);
});
