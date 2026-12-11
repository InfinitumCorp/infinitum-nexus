import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ContextVault, type MemoryEntry } from "./vault.ts";

const SEALED = Buffer.from("IF512", "ascii").toString("base64").replace(/=+$/, "");

/** The stored entries, straight off the vault: what `recall` decrypts is not here. */
const stored = (v: ContextVault): MemoryEntry[] => (v as unknown as { entries: MemoryEntry[] }).entries;

test("what is stored is ciphertext that does not contain the plaintext", () => {
  const v = new ContextVault();
  v.remember("agent-a", "the customer wants teal, not blue");
  const [raw] = stored(v);
  assert.ok(raw!.content.startsWith(SEALED), "the stored content is sealed");
  assert.ok(!raw!.content.includes("teal"));
  assert.equal(v.recall("agent-a")[0]?.content, "the customer wants teal, not blue");
});

test("an explicit 64-byte secret round-trips and a short one is refused", () => {
  const v = new ContextVault({ secret: randomBytes(64) });
  v.remember("agent-a", "kept");
  assert.equal(v.recall("agent-a")[0]?.content, "kept");
  assert.throws(() => new ContextVault({ secret: randomBytes(32) }), /64 bytes/);
});

test("two identical memories produce different ciphertext", () => {
  const v = new ContextVault();
  v.remember("agent-a", "same words");
  v.remember("agent-a", "same words");
  const [a, b] = stored(v);
  assert.notEqual(a!.content, b!.content, "each entry has its own key and nonce");
  assert.deepEqual(v.recall("agent-a").map((e) => e.content), ["same words", "same words"]);
});

test("a legacy plaintext entry still reads", () => {
  const v = new ContextVault();
  stored(v).push({ id: "mem_old", agentId: "agent-a", content: "plain before", tags: [], createdAt: new Date().toISOString() });
  assert.equal(v.recall("agent-a")[0]?.content, "plain before");
});

test("a tampered entry throws", () => {
  const v = new ContextVault();
  v.remember("agent-a", "original");
  const [raw] = stored(v);
  const at = raw!.content.length - 6;
  raw!.content = raw!.content.slice(0, at) + (raw!.content[at] === "A" ? "B" : "A") + raw!.content.slice(at + 1);
  assert.throws(() => v.recall("agent-a"));
});
