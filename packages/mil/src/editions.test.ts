import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MIL_EDITIONS,
  assertMilEdition,
  isMilEdition,
  milEditionForProduct,
  type MilEditionId,
} from "./editions.ts";
import { MIL_HARDWARE_PRODUCTS } from "./hardware.ts";
import type { MilHardwareProduct } from "./hardware.ts";
import { MIL_RULES, assertMilRules, checkMilRules, type MilRuleSubject } from "./rules.ts";
// The restated copy above is only useful if it is held to the real catalog. The
// path is relative because the package has no `exports` map and no built entry.
import { HARDWARE_CATALOG } from "../../hardware/src/catalog.ts";

const ALL_IDS: readonly MilEditionId[] = [
  "daemon-mil",
  "slug-mil",
  "orbis-mil",
  "pollen-mil",
  "flower-mil",
  "eon-mil",
  "argus-mil",
  "aether-mil",
  "throne-mil",
];

const WORDMARK_ONLY: readonly MilEditionId[] = ["aether-mil", "throne-mil"];

const NUMBERED_IDS: readonly MilEditionId[] = ALL_IDS.filter((id) => !WORDMARK_ONLY.includes(id));

test("all nine edition ids are present and nothing else is", () => {
  assert.deepEqual(Object.keys(MIL_EDITIONS).sort(), [...ALL_IDS].sort());
  for (const id of ALL_IDS) {
    assert.equal(MIL_EDITIONS[id].id, id, id);
    assert.equal(MIL_EDITIONS[id].wordmarkId, id, `${id} wordmark`);
  }
});

test("each numbered edition's product is its id prefix, at the catalog's casing", () => {
  // Catalog casing: Flower, E(O)N and >_ARGUS.
  const CASING: Readonly<Record<string, string>> = { flower: "Flower", eon: "E(O)N", argus: ">_ARGUS" };
  for (const id of NUMBERED_IDS) {
    const edition = MIL_EDITIONS[id];
    // E(O)N's id is "eon-mil" and >_ARGUS's is "argus-mil", while each product
    // keeps the catalog's exact casing.
    assert.equal(edition.product, CASING[edition.product.toLowerCase()] ?? edition.product.toUpperCase(), id);
    assert.equal(id, `${edition.product.toLowerCase().replace(/[^a-z0-9]/g, "")}-mil`, `${id} product`);
  }
  assert.equal(MIL_EDITIONS["daemon-mil"].product, "DAEMON");
  assert.equal(MIL_EDITIONS["slug-mil"].product, "SLUG");
  assert.equal(MIL_EDITIONS["orbis-mil"].product, "ORBIS");
  assert.equal(MIL_EDITIONS["pollen-mil"].product, "POLLEN");
  assert.equal(MIL_EDITIONS["flower-mil"].product, "Flower");
  assert.equal(MIL_EDITIONS["eon-mil"].product, "E(O)N");
  assert.equal(MIL_EDITIONS["argus-mil"].product, ">_ARGUS");
});

test("every edition has a domain and a one-line summary", () => {
  const domains = new Set(["air", "land", "base", "wearable", "sensor", "comms", "command"]);
  for (const id of ALL_IDS) {
    const edition = MIL_EDITIONS[id];
    assert.ok(domains.has(edition.domain), `${id} domain ${edition.domain}`);
    assert.ok(edition.summary.trim().length > 0, `${id} summary`);
    assert.ok(!edition.summary.includes("\n"), `${id} summary is one line`);
  }
});

test("the only editions without a hardware product are the two wordmark-only ones", () => {
  const noProduct = ALL_IDS.filter((id) => !MIL_HARDWARE_PRODUCTS.some((p) => p.id === MIL_EDITIONS[id].product));
  assert.deepEqual(noProduct.sort(), [...WORDMARK_ONLY].sort());
});

test("catalog parity holds in both directions", () => {
  // Every edition whose product is a hardware id must be marked hasMilEdition.
  for (const id of NUMBERED_IDS) {
    const row = MIL_HARDWARE_PRODUCTS.find((p) => p.id === MIL_EDITIONS[id].product);
    assert.ok(row, `${id}: ${MIL_EDITIONS[id].product} is not a hardware product`);
    assert.equal(row.hasMilEdition, true, `${id}: ${row.id} must be marked hasMilEdition`);
  }
  // Every hardware product marked hasMilEdition must have an edition.
  for (const row of MIL_HARDWARE_PRODUCTS) {
    if (!row.hasMilEdition) continue;
    const edition = Object.values(MIL_EDITIONS).filter((e) => e.product === row.id);
    assert.equal(edition.length, 1, `${row.id} needs exactly one edition, has ${edition.length}`);
  }
});

// The same parity, but against `packages/hardware` itself rather than the restated copy.
const CATALOG: readonly MilHardwareProduct[] = Object.values(HARDWARE_CATALOG).map((p) => ({
  id: p.id,
  hasMilEdition: p.hasMilEdition,
}));

test("the restated hardware list matches the real catalog", () => {
  assert.deepEqual(
    [...MIL_HARDWARE_PRODUCTS].sort((a, b) => a.id.localeCompare(b.id)),
    [...CATALOG].sort((a, b) => a.id.localeCompare(b.id)),
  );
});

test("the real catalog agrees with the edition registry, both ways", () => {
  for (const id of NUMBERED_IDS) {
    const row = CATALOG.find((p) => p.id === MIL_EDITIONS[id].product);
    assert.ok(row, `${id}: ${MIL_EDITIONS[id].product} is not in HARDWARE_CATALOG`);
    assert.equal(row.hasMilEdition, true, `${row.id} must be marked hasMilEdition`);
  }
  for (const row of CATALOG) {
    if (!row.hasMilEdition) continue;
    assert.equal(Object.values(MIL_EDITIONS).filter((e) => e.product === row.id).length, 1, row.id);
  }
  // No hardware id is invented by the registry.
  const catalogIds: string[] = CATALOG.map((p) => p.id);
  for (const id of NUMBERED_IDS) assert.ok(catalogIds.includes(MIL_EDITIONS[id].product), id);
});

test("isMilEdition narrows only MIL ids", () => {
  assert.equal(isMilEdition("daemon-mil"), true);
  assert.equal(isMilEdition("throne-mil"), true);
  for (const other of ["daemon", "veil", ""]) assert.equal(isMilEdition(other), false, other);
});

test("assertMilEdition throws the documented message", () => {
  assert.equal(assertMilEdition("eon-mil"), "eon-mil");
  assert.throws(() => assertMilEdition("veil"), { message: "not a MIL edition: veil" });
  assert.throws(() => assertMilEdition(""), { message: "not a MIL edition: " });
});

test("milEditionForProduct returns the edition and throws for unknown or non-MIL products", () => {
  assert.equal(milEditionForProduct("DAEMON"), MIL_EDITIONS["daemon-mil"]);
  assert.equal(milEditionForProduct(">_ARGUS"), MIL_EDITIONS["argus-mil"]);
  assert.throws(() => milEditionForProduct("VEIL"), { message: "no MIL edition for product: VEIL" });
  assert.throws(() => milEditionForProduct(""), { message: "no MIL edition for product: " });
});

test("MIL_RULES states the four rule ids once each", () => {
  assert.deepEqual(
    MIL_RULES.map((r) => r.id),
    ["no-public-exchange", "no-rewards", "no-public-material-unapproved", "person-approval"],
  );
  for (const rule of MIL_RULES) assert.ok(rule.text.trim().length > 0);
});

test("checkMilRules names each violation", () => {
  const clean: MilRuleSubject = { reportsToExchange: false, earnsRewards: false, publicMaterial: false };
  assert.deepEqual(checkMilRules(clean), []);
  assert.deepEqual(checkMilRules({ ...clean, reportsToExchange: true }), ["no-public-exchange"]);
  assert.deepEqual(checkMilRules({ ...clean, earnsRewards: true }), ["no-rewards"]);
  assert.deepEqual(checkMilRules({ ...clean, publicMaterial: true }), ["no-public-material-unapproved"]);
  assert.deepEqual(checkMilRules({ reportsToExchange: true, earnsRewards: true, publicMaterial: true }), [
    "no-public-exchange",
    "no-rewards",
    "no-public-material-unapproved",
  ]);
});

test("assertMilRules throws on a violation and passes a clean subject", () => {
  assert.doesNotThrow(() => assertMilRules({ reportsToExchange: false, earnsRewards: false, publicMaterial: false }));
  assert.throws(
    () => assertMilRules({ reportsToExchange: true, earnsRewards: false, publicMaterial: false }),
    /MIL rules violated: no-public-exchange/,
  );
  const three = assert.throws;  three(() => assertMilRules({ reportsToExchange: true, earnsRewards: true, publicMaterial: true }), {
    message: /no-public-exchange, no-rewards, no-public-material-unapproved/,
  });
});
