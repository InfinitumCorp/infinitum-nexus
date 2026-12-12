import test from "node:test";
import assert from "node:assert/strict";
import { assertSameHash, parseSha256Sum } from "./fetch-geo-dat.mjs";

test("official sha256sum lines match the lockfile pin", () => {
  const official = parseSha256Sum("eedb24b3b9fcba27e06b92c0428dab90d9496083091ae4cf39e11387fd99d0e2  geoip.dat\n", "geoip.dat");
  assertSameHash("geoip.dat", official, official, "eedb24b3b9fcba27e06b92c0428dab90d9496083091ae4cf39e11387fd99d0e2");
  assert.throws(() => assertSameHash("geoip.dat", "aa", official, official), /SHA-256 mismatch/);
  assert.throws(() => parseSha256Sum("nope\n", "geoip.dat"), /not in the .sha256sum/);
});

import { readFileSync } from "node:fs";
import {
  assertAllowedUrl,
  fetchEntry,
  MAX_SUM_BYTES,
  readCapped,
  validateLockEntry,
} from "./fetch-geo-dat.mjs";

const lock = JSON.parse(readFileSync(new URL("../geo-dat.lock.json", import.meta.url), "utf8"));

test("the committed geo-dat.lock.json entries validate", () => {
  for (const key of ["geoip", "geosite"]) assert.equal(validateLockEntry(key, lock[key]), lock[key]);
});

test("lock entries with unsafe fields are refused", () => {
  const base = lock.geoip;
  assert.throws(() => validateLockEntry("geoip", undefined), /missing entry/);
  assert.throws(() => validateLockEntry("geoip", { ...base, filename: "../../etc/geoip.dat" }), /plain \*\.dat/);
  assert.throws(() => validateLockEntry("geoip", { ...base, filename: "geoip.bin" }), /plain \*\.dat/);
  assert.throws(() => validateLockEntry("geoip", { ...base, sha256: "abc" }), /SHA-256 hex/);
  assert.throws(() => validateLockEntry("geoip", { ...base, url: base.url.replace("https:", "http:") }), /only https/);
  assert.throws(() => validateLockEntry("geoip", { ...base, url: "https://evil.example/geoip.dat" }), /not allowed/);
  assert.throws(() => validateLockEntry("geoip", { ...base, sha256sumUrl: base.url + ".sha512sum" }), /\.sha256sum next to/);
  assert.throws(() => validateLockEntry("geoip", { ...base, asset: "dlc.dat" }), /does not point at/);
});

test("assertAllowedUrl rejects credentials, other hosts and junk", () => {
  assert.equal(assertAllowedUrl("https://github.com/x").hostname, "github.com");
  assert.throws(() => assertAllowedUrl("https://user:pw@github.com/x"), /credentials/);
  assert.throws(() => assertAllowedUrl("https://github.com.evil.example/x"), /not allowed/);
  assert.throws(() => assertAllowedUrl("not a url"), /not a valid URL/);
});

test("readCapped enforces the byte limit from the header and the stream", async () => {
  const small = new Response("hello");
  assert.equal((await readCapped(small, 10, "small")).toString(), "hello");
  const declared = new Response("x", { headers: { "content-length": "999" } });
  await assert.rejects(readCapped(declared, 10, "declared"), /over the 10 byte limit/);
  const streamed = new Response("x".repeat(50));
  await assert.rejects(readCapped(streamed, 10, "streamed"), /over the 10 byte limit/);
});

test("fetchEntry checks the downloaded bytes and refuses redirects off the allowlist", async () => {
  const { createHash } = await import("node:crypto");
  const payload = Buffer.from("fake geoip payload");
  const digest = createHash("sha256").update(payload).digest("hex");
  const entry = { ...lock.geoip, sha256: digest };
  const respond = (body, url) => {
    const res = new Response(body);
    Object.defineProperty(res, "url", { value: url });
    return res;
  };
  const good = async (url) => respond(url.endsWith(".sha256sum") ? `${digest}  geoip.dat\n` : payload, url);
  assert.deepEqual(await fetchEntry(entry, good), payload);

  const tampered = async (url) => respond(url.endsWith(".sha256sum") ? `${digest}  geoip.dat\n` : "other bytes", url);
  await assert.rejects(fetchEntry(entry, tampered), /SHA-256 mismatch/);

  const offsite = async (url) => respond("x", "https://evil.example/geoip.dat");
  await assert.rejects(fetchEntry(entry, offsite), /not allowed/);

  const huge = async (url) => respond("a".repeat(MAX_SUM_BYTES + 1), url);
  await assert.rejects(fetchEntry(entry, huge), /byte limit/);
});
