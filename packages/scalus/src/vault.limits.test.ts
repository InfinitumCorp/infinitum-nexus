import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runAgent } from "./agent.ts";
import { echoTool } from "./tools.ts";
import { ContextVault, VaultFullError } from "./vault.ts";

const contents = (v: ContextVault, id = "a") => v.recall(id).map((e) => e.content);

describe("Context Vault limits", () => {
  it("drops the oldest run log to make room", () => {
    const v = new ContextVault({ maxEntries: 3 });
    v.remember("a", "kept by hand");
    v.remember("a", "run 1", ["run"], { transient: true });
    v.remember("a", "run 2", ["run"], { transient: true });
    v.remember("a", "run 3", ["run"], { transient: true });
    assert.deepEqual(contents(v), ["kept by hand", "run 2", "run 3"]);
  });

  it("never drops an explicit memory, whatever its tags", () => {
    const v = new ContextVault({ maxEntries: 2 });
    v.remember("a", "one", ["run"]);
    v.remember("a", "two");
    assert.throws(() => v.remember("a", "three"), VaultFullError);
    assert.deepEqual(contents(v), ["one", "two"]);
    v.clear("a");
    v.remember("a", "three");
    assert.deepEqual(contents(v), ["three"]);
  });

  it("bounds stored size and drops nothing when the new entry cannot fit", () => {
    const probe = new ContextVault().remember("a", "x".repeat(100)).content.length;
    const v = new ContextVault({ maxBytes: probe * 2 });
    v.remember("a", "r".repeat(100), ["run"], { transient: true });
    assert.throws(() => v.remember("a", "y".repeat(1000)), VaultFullError);
    assert.equal(v.recall("a").length, 1);
    v.remember("a", "s".repeat(100));
    v.remember("a", "t".repeat(100));
    assert.deepEqual(contents(v).map((c) => c[0]), ["s", "t"]);
  });

  it("still runs an agent when the vault has no room for its log", async () => {
    const v = new ContextVault({ maxEntries: 1 });
    v.remember("a", "pinned");
    const result = await runAgent({ id: "a", name: "A", role: "r", tools: [echoTool], vault: v }, "hello");
    assert.equal(result.toolCalls.length, 1);
    assert.deepEqual(result.memory?.map((e) => e.content), ["pinned"]);
  });
});
