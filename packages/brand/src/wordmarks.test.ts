import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MIL_WORDMARKS,
  WORDMARKS,
  isMilWordmark,
  wordmark,
  wordmarkHtml,
  wordmarkText,
  type MilProductPublicId,
  type MilWordmarkId,
} from "./wordmarks.ts";

test("every product renders with ™", () => {
  for (const w of WORDMARKS) {
    assert.match(wordmarkText(w.id), /™/);
    assert.match(wordmarkHtml(w.id), /<sup class="tm">™<\/sup>/);
  }
});

test("symbols are kept and escaped in HTML", () => {
  assert.equal(wordmarkText("veil"), "VEIL</>™");
  assert.equal(wordmarkHtml("veil"), 'VEIL&lt;/&gt;<sup class="tm">™</sup>');
  assert.equal(wordmarkText("aether-mil"), "ÆTHER™ MIL");
  assert.equal(wordmarkText("metatron"), "METATRON¹⁰⁰™");
});

test("static UI copies of brand.css match the source", () => {
  const src = readFileSync(new URL("../brand.css", import.meta.url), "utf8");
  for (const copy of ["../../../apps/spectre/public/brand.css", "../../../apps/veil/brand.css"]) {
    assert.equal(readFileSync(new URL(copy, import.meta.url), "utf8"), src, `${copy} is stale — run pnpm brand:sync`);
  }
});

test("every MIL edition keeps the public mark and appends ™ MIL", () => {
  assert.equal(MIL_WORDMARKS.length, 9);
  for (const mil of MIL_WORDMARKS) {
    const publicId = mil.id.replace(/-mil$/, "") as MilProductPublicId;
    const product = wordmark(publicId);
    assert.equal(mil.mark, product.mark, `${mil.id} must keep the mark of ${publicId}`);
    assert.equal(mil.edition, "MIL");
    assert.equal(mil.name, `${product.name} MIL`);
    assert.equal(wordmarkText(mil.id), `${product.mark}™ MIL`);
  }
});

test("every MIL edition is in MIL_WORDMARKS and recognised by isMilWordmark", () => {
  const milIds = new Set(MIL_WORDMARKS.map((w) => w.id));
  assert.equal(milIds.size, 9);
  const expected: readonly MilWordmarkId[] = [
    "daemon-mil", "slug-mil", "orbis-mil", "pollen-mil", "flower-mil",
    "eon-mil", "argus-mil", "aether-mil", "throne-mil",
  ];
  for (const id of expected) {
    assert.ok(milIds.has(id), `${id} is missing from MIL_WORDMARKS`);
    assert.ok(isMilWordmark(id));
    assert.equal(wordmark(id).id, id);
  }
  for (const id of ["veil", "argus", "aether", "throne"] as const) {
    assert.equal(isMilWordmark(id), false, `${id} is not a MIL edition`);
  }
});

test("public marks are unchanged", () => {
  assert.equal(wordmarkText("argus"), ">_ARGUS™");
  assert.equal(wordmarkText("flower"), "Flower™");
  assert.equal(wordmarkText("orbis"), "ORBIS™");
  assert.equal(wordmarkText("pollen"), "POLLEN™");
  assert.equal(wordmarkText("eon"), "E(O)N™");
  assert.equal(wordmarkText("throne"), "#THRONE™");
  assert.equal(wordmarkText("aether"), "ÆTHER™");
  assert.equal(wordmarkText("daemon"), "DAEMON™");
  assert.equal(wordmarkText("slug"), "SLUG™");
});

test("a MIL edition renders with the raised ™ in HTML", () => {
  assert.equal(wordmarkHtml("daemon-mil"), 'DAEMON<sup class="tm">™</sup> MIL');
});
