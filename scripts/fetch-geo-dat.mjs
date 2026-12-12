/**
 * Download pinned v2fly geoip.dat and geosite.dat into data/geo/.
 * Checks each file against the official .sha256sum asset and geo-dat.lock.json.
 * A mismatch deletes the download and exits. The binaries are not committed.
 *
 *   node scripts/fetch-geo-dat.mjs
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "data", "geo");

export function parseSha256Sum(text, filename) {
  const lines = String(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const match = line.match(/^([a-f0-9]{64})(?:\s+\*?(\S+))?$/i);
    if (!match) continue;
    if (!match[2] || match[2] === filename || match[2].endsWith("/" + filename)) return match[1].toLowerCase();
  }
  throw new Error(`official checksum for ${filename} was not in the .sha256sum asset`);
}

export function assertSameHash(label, actual, official, locked) {
  const got = String(actual).toLowerCase();
  const published = String(official).toLowerCase();
  const pin = String(locked).toLowerCase();
  if (got === published && got === pin) return;
  const error = new Error(
    `${label} SHA-256 mismatch\n  downloaded: ${got}\n  official:   ${published}\n  lockfile:   ${pin}`,
  );
  error.code = "GEO_DAT_HASH_MISMATCH";
  throw error;
}

/** Hosts the pinned assets (and their release redirects) may come from. */
export const ALLOWED_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
/** geoip.dat and dlc.dat are a few MB; anything far larger is not the pinned file. */
export const MAX_DAT_BYTES = 64 * 1024 * 1024;
export const MAX_SUM_BYTES = 4 * 1024;
export const DOWNLOAD_TIMEOUT_MS = 120_000;

export function assertAllowedUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new Error(`geo-dat: not a valid URL: ${url}`);
  }
  if (parsed.protocol !== "https:") throw new Error(`geo-dat: only https URLs are allowed: ${url}`);
  if (parsed.username || parsed.password) throw new Error(`geo-dat: URLs must not carry credentials`);
  if (!ALLOWED_HOSTS.has(parsed.hostname)) throw new Error(`geo-dat: host ${parsed.hostname} is not allowed`);
  return parsed;
}

/** Checks one geo-dat.lock.json entry before anything is downloaded or written. */
export function validateLockEntry(key, entry) {
  if (!entry || typeof entry !== "object") throw new Error(`geo-dat.lock.json: missing entry "${key}"`);
  for (const field of ["asset", "filename", "url", "sha256sumUrl", "sha256"]) {
    if (typeof entry[field] !== "string" || entry[field] === "") {
      throw new Error(`geo-dat.lock.json: ${key}.${field} must be a non-empty string`);
    }
  }
  if (!/^[a-f0-9]{64}$/i.test(entry.sha256)) throw new Error(`geo-dat.lock.json: ${key}.sha256 is not a SHA-256 hex digest`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.dat$/.test(entry.filename)) {
    throw new Error(`geo-dat.lock.json: ${key}.filename must be a plain *.dat file name`);
  }
  const url = assertAllowedUrl(entry.url);
  const sumUrl = assertAllowedUrl(entry.sha256sumUrl);
  if (!url.pathname.endsWith("/" + entry.asset)) throw new Error(`geo-dat.lock.json: ${key}.url does not point at ${entry.asset}`);
  if (sumUrl.pathname !== url.pathname + ".sha256sum") {
    throw new Error(`geo-dat.lock.json: ${key}.sha256sumUrl must be the .sha256sum next to ${entry.asset}`);
  }
  return entry;
}

/** Reads a response body, refusing once it grows past maxBytes. */
export async function readCapped(response, maxBytes, label) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${label} is ${declared} bytes, over the ${maxBytes} byte limit`);
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new Error(`${label} is over the ${maxBytes} byte limit`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

async function download(url, maxBytes, fetchImpl = fetch) {
  assertAllowedUrl(url);
  const response = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  if (response.url) assertAllowedUrl(response.url);
  return readCapped(response, maxBytes, url);
}

export async function fetchEntry(entry, fetchImpl = fetch) {
  const officialText = new TextDecoder().decode(await download(entry.sha256sumUrl, MAX_SUM_BYTES, fetchImpl));
  const official = parseSha256Sum(officialText, entry.asset);
  const bytes = await download(entry.url, MAX_DAT_BYTES, fetchImpl);
  const actual = createHash("sha256").update(bytes).digest("hex");
  assertSameHash(entry.filename, actual, official, entry.sha256);
  return bytes;
}

async function main() {
  const lock = JSON.parse(readFileSync(join(root, "geo-dat.lock.json"), "utf8"));
  mkdirSync(outDir, { recursive: true });
  for (const key of ["geoip", "geosite"]) {
    let entry;
    try {
      entry = validateLockEntry(key, lock[key]);
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
      return;
    }
    const dest = join(outDir, entry.filename);
    const tmp = dest + ".partial";
    try {
      const bytes = await fetchEntry(entry);
      writeFileSync(tmp, bytes);
      renameSync(tmp, dest);
      console.log(`${entry.filename} sha256 ${entry.sha256} -> data/geo/${entry.filename}`);
    } catch (err) {
      rmSync(tmp, { force: true });
      rmSync(dest, { force: true });
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
      return;
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

export { dirname };
