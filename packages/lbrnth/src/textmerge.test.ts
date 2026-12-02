import { test } from "node:test";
import assert from "node:assert/strict";
import { matchLines, mergeText, TEXT_MERGE_MAX_BYTES } from "./textmerge.ts";
import { Labyrinth, MemoryStorage } from "./index.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => b === null ? null : new TextDecoder().decode(b);
const merge = (base: string, ours: string, theirs: string) => dec(mergeText(enc(base), enc(ours), enc(theirs)));

function lcsLength(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  return dp[0][0];
}
let seed = 0x2a;
const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const randomLines = (len: number) => Array.from({ length: len }, () => "abcde"[rand(5)]);

test("Myers matching is a valid longest common subsequence", () => {
  for (let round = 0; round < 400; round++) {
    const a = randomLines(rand(14)); const b = randomLines(rand(14));
    const m = matchLines(a, b)!;
    let last = -1; let count = 0;
    for (let i = 0; i < a.length; i++) {
      if (m[i] < 0) continue;
      assert.equal(a[i], b[m[i]]); assert.ok(m[i] > last); last = m[i]; count++;
    }
    assert.equal(count, lcsLength(a, b), `${a.join("")} / ${b.join("")}`);
  }
});

test("one-sided and identical edits merge to that edit", () => {
  for (let round = 0; round < 200; round++) {
    const base = randomLines(rand(10)).map(l => l + "\n").join("");
    const edit = randomLines(rand(10)).map(l => l + "\n").join("");
    assert.equal(merge(base, base, edit), edit);
    assert.equal(merge(base, edit, base), edit);
    assert.equal(merge(base, edit, edit), edit);
  }
});

test("non-overlapping edits on both sides combine; overlapping edits conflict", () => {
  const base = "one\ntwo\nthree\nfour\nfive\n";
  assert.equal(merge(base, "ONE\ntwo\nthree\nfour\nfive\n", "one\ntwo\nthree\nfour\nFIVE\n"), "ONE\ntwo\nthree\nfour\nFIVE\n");
  assert.equal(merge(base, "zero\none\ntwo\nthree\nfour\nfive\n", "one\ntwo\nthree\nfour\nfive\nsix\n"), "zero\none\ntwo\nthree\nfour\nfive\nsix\n");
  assert.equal(merge(base, "one\nthree\nfour\nfive\n", "one\ntwo\nthree\nfour\n"), "one\nthree\nfour\n");
  assert.equal(merge(base, "one\nTWO\nthree\nfour\nfive\n", "one\n2\nthree\nfour\nfive\n"), null);
  assert.equal(merge(base, "one\ntwo\nA\nthree\nfour\nfive\n", "one\ntwo\nB\nthree\nfour\nfive\n"), null);
});

test("line endings and a missing final newline are kept byte for byte", () => {
  assert.equal(merge("a\r\nb\r\nc", "A\r\nb\r\nc", "a\r\nb\r\nC"), "A\r\nb\r\nC");
  assert.equal(merge("a\nb", "a\nb\n", "a\nb"), "a\nb\n");
});

test("binary, non-UTF-8 and oversized inputs are never line-merged", () => {
  assert.equal(mergeText(Uint8Array.of(0, 1), Uint8Array.of(0, 2), Uint8Array.of(0, 3)), null);
  assert.equal(mergeText(Uint8Array.of(0xff, 10), Uint8Array.of(0xfe, 10), Uint8Array.of(0xff, 10, 65)), null);
  const big = new Uint8Array(TEXT_MERGE_MAX_BYTES + 1).fill(97);
  assert.equal(mergeText(big, enc("x"), enc("y")), null);
  assert.equal(matchLines(randomLines(50), randomLines(50), 3), null);
});

test("branch merge combines a text file both branches edited and reports it", () => {
  const storage = new MemoryStorage();
  const lab = new Labyrinth({ storage, entitled: () => true, can: () => true, canProvision: () => true, clock: () => new Date("2026-12-02T10:00:00Z") });
  lab.createOrganization("alice", "org", "Org");
  const sdk = lab.forClient("alice", "org");
  const repo = sdk.createRepository("code");
  const base = sdk.commit(repo.id, { branch: "main", expectedHead: null, message: "b", changes: { "app.ts": "import a\n\nfunction f() {}\n\nexport {}\n", "img.bin": Uint8Array.of(1, 2) } });
  sdk.createBranch(repo.id, "feature", base.id);
  const m = sdk.commit(repo.id, { branch: "main", expectedHead: base.id, message: "m", changes: { "app.ts": "import a\nimport b\n\nfunction f() {}\n\nexport {}\n" } });
  sdk.commit(repo.id, { branch: "feature", expectedHead: base.id, message: "f", changes: { "app.ts": "import a\n\nfunction f() {}\n\nexport { f }\n" } });
  const r = sdk.merge(repo.id, { source: "feature", target: "main", expectedHead: m.id, message: "merge" });
  assert.equal(r.status, "merged");
  if (r.status !== "merged") return;
  assert.deepEqual(r.textMerged, ["app.ts"]);
  assert.equal(Buffer.from(sdk.readFile(repo.id, r.commit.id, "app.ts")).toString(), "import a\nimport b\n\nfunction f() {}\n\nexport { f }\n");
  // The merged object is stored and verified on reload.
  const again = new Labyrinth({ storage, entitled: () => true, can: () => true, canProvision: () => true }).forClient("alice", "org");
  assert.equal(Buffer.from(again.readFile(repo.id, r.commit.id, "app.ts")).toString().includes("export { f }"), true);
});
