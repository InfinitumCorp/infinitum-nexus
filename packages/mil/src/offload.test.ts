import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
// The real Data Exchange, deliberately imported by signal (not type) path so the
// tests drive the package that owns the public surface rather than a mock of it.
import { DataExchange, DATA_LICENSING, EonCollector, AetherCollector, VeilCollector } from "@infinitum/data-exchange";
import type { ProductCollector } from "@infinitum/data-exchange/collectors";
import { ALL_MIL_PRODUCTS, MIL_OFFLOAD_REASON, MIL_SAMPLES, offload, stripMilPrefix, type MilProductId } from "./offload.ts";

const COLLECTORS = {
  eon: EonCollector,
  aether: AetherCollector,
  veil: VeilCollector,
} as const;

/** A real collector on a live exchange with the data-licensing consent already granted. */
async function openExchange(product: "eon" | "aether" | "veil"): Promise<ProductCollector> {
  const dx = new DataExchange();
  await dx.consent.grant({ cid: "cid_operator", product, scopes: ["usage_metrics"], purpose: DATA_LICENSING });
  const Collector = COLLECTORS[product];
  return new Collector(dx) as ProductCollector;
}

function spy(collector: ProductCollector) {
  const calls: string[] = [];
  const original = collector.collect.bind(collector);
  collector.collect = (cid: string) => {
    calls.push(cid);
    return original(cid);
  };
  return calls;
}

/**
 * The comma-separated schema a collector declares: the nearest `schema:` after
 * its `product:`. The source is read from the real package via `resolve()`, so
 * this keeps working from compiled output too.
 */
function collectorSchema(product: string): string[] {
  const file = new URL("../../data-exchange/src/collectors.ts", import.meta.url);
  const source = readFileSync(realpathSync(fileURLToPath(file)), "utf8");
  const tail = source.slice(source.indexOf(`"${product}"`));
  assert.ok(tail.length > 0, `no collector for ${product}`);
  const schema = /schema: "([^"]+)"/.exec(tail)?.[1];
  assert.ok(schema, `no schema found for ${product}`);
  return schema.split(",");
}

test("a MIL product stays local with the documented reason", async () => {
  for (const product of ALL_MIL_PRODUCTS) {
    const result = await offload(`${product}-mil`, "cid_operator", await openExchange("eon"), MIL_SAMPLES.eon);
    assert.deepEqual(result, { delivered: false, reason: MIL_OFFLOAD_REASON }, product);
  }
  assert.match(MIL_OFFLOAD_REASON, /docs\/MIL\.md MIL-08/);
});

test("the collector of a MIL product is never called, under either id spelling", async () => {
  // Those two products do have a public collector, so a leak would show up here.
  for (const product of ["eon-mil", "aether-mil", "E(O)N-mil"] as const) {
    const collector = await openExchange(product === "aether-mil" ? "aether" : "eon");
    const calls = spy(collector);
    await offload(product, "cid_operator", collector, MIL_SAMPLES.eon);
    assert.deepEqual(calls, [], `${product} collector must stay untouched`);
  }
  // The rest have no public product at all: the same collector must stay untouched.
  const collector = await openExchange("eon");
  const calls = spy(collector);
  for (const product of ["daemon-mil", "slug-mil", "orbis-mil", "pollen-mil", "flower-mil", "argus-mil"]) {
    await offload(product, "cid_operator", collector, MIL_SAMPLES.eon);
  }
  assert.deepEqual(calls, []);
});

test("a MIL sample's keys are accepted by its underlying collector when forced through", async () => {
  // `eon` is the only sampled product with a public collector; drive the real one.
  const collector = await openExchange("eon");
  assert.equal((await offload("eon-mil", "cid_operator", collector, MIL_SAMPLES.eon)).delivered, false);
  const forced = await collector.collect("cid_operator", MIL_SAMPLES.eon);
  assert.ok(forced, "eon must still yield an envelope");
  // Each collector reads the sample keys by the names in its declared schema.
  for (const key of Object.keys(MIL_SAMPLES.eon)) {
    assert.ok(collectorSchema("eon").includes(key), key);
  }
  // aether has no sample of its own (MIL_SAMPLES is keyed by the seven hardware
  // products), but its collector schema is the shape a caller would fill.
  assert.deepEqual(collectorSchema("aether"), [
    "hopCount",
    "uptimeHours",
    "tier",
  ]);
});

test("the hardware MIL products match the catalog telemetry their samples borrow", () => {
  // No collector exists for these, so the schema source is the catalog telemetry.
  const TELEMETRY: Readonly<Record<string, string[]>> = {
    daemon: ["lat", "lon", "batteryPct", "linkQuality"],
    slug: ["speedMs", "batteryPct", "obstacleM", "tiltDeg"],
    orbis: ["batteryPct", "impactCount", "x", "z"],
    pollen: ["activeUnits", "coveragePct", "minBatteryPct"],
    flower: ["dockedUnits", "powerW", "tempC"],
    argus: ["sensorsOnline", "confirmedTracks", "scanRateHz"],
  };
  for (const [product, allowed] of Object.entries(TELEMETRY)) {
    for (const key of Object.keys(MIL_SAMPLES[product as MilProductId])) {
      assert.ok(allowed.includes(key), `${product} sample key "${key}" is not catalog telemetry`);
    }
  }
});

test("software MIL editions stay local while the public product still delivers", async () => {
  const collector = await openExchange("veil");
  const calls = spy(collector);
  for (const product of ["spectre-mil", "eidetic-mil", "hrvst-mil", "cumulus-mil", "firmament-mil"]) {
    const result = await offload(product, "cid_operator", collector, MIL_SAMPLES.eon);
    assert.deepEqual(result, { delivered: false, reason: MIL_OFFLOAD_REASON }, product);
    assert.equal(stripMilPrefix(product), product.slice(0, -4), product);
  }
  assert.deepEqual(calls, []);
  const pub = await offload("spectre", "cid_operator", collector, MIL_SAMPLES.eon);
  assert.equal(pub.delivered, true);
  assert.deepEqual(calls, ["cid_operator"]);
});

test("a public product runs the collector and delivers an envelope", async () => {
  const collector = await openExchange("veil");
  const calls = spy(collector);
  const result = await offload("veil", "cid_operator", collector, MIL_SAMPLES.eon);
  assert.equal(result.delivered, true);
  assert.equal(result.reason, undefined);
  assert.deepEqual(Object.keys(result.envelope as object), ["datasetId"]);
  assert.deepEqual(calls, ["cid_operator"]);
});

test("a public product without a collector throws", async () => {
  await assert.rejects(offload("veil", "cid_operator"), /no Data Exchange collector for veil/);
});

test("stripMilPrefix maps the seven ids", () => {
  assert.deepEqual(ALL_MIL_PRODUCTS.map((p) => stripMilPrefix(`${p}-mil`)), [...ALL_MIL_PRODUCTS]);
  assert.equal(stripMilPrefix("E(O)N-mil"), "E(O)N");
});

test("stripMilPrefix throws for a product that is not a MIL edition", () => {
  assert.throws(() => stripMilPrefix("veil"), { message: "not a MIL edition: veil" });
  assert.throws(() => stripMilPrefix("-mil"), { message: "not a MIL edition: -mil" });
  assert.throws(() => stripMilPrefix("veil-mil"), { message: "not a MIL edition: veil-mil" });
});

test("every MIL product has a non-empty sample and no extra product does", () => {
  assert.deepEqual(Object.keys(MIL_SAMPLES).sort(), [...ALL_MIL_PRODUCTS].sort());
  for (const product of ALL_MIL_PRODUCTS) assert.ok(Object.keys(MIL_SAMPLES[product]).length > 0, product);
});
