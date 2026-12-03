import { test } from "node:test";
import assert from "node:assert/strict";
import { scanFiles, scanText, secretFingerprint } from "./secret-scan.ts";

// Synthetic values assembled at runtime so no secret-shaped literal is committed.
const ghToken = "gh" + "p_" + "a".repeat(36);
const awsKey = "AK" + "IA" + "ABCDEFGHIJKLMNOP";
const pemHeader = "-----BEGIN " + "RSA PRIVATE KEY-----";
const stripeKey = "sk" + "_live_" + "x".repeat(20);
const genericValue = "correct-horse-battery";

test("detects each known token format on the right line and column", () => {
  const text = [
    "first line",
    `token = ${ghToken}`,
    `id=${awsKey}`,
    pemHeader,
    `const s = "${stripeKey}"`,
  ].join("\n");
  const findings = scanText("config/app.env", text);
  const byRule = Object.fromEntries(findings.map(f => [f.ruleId, f]));
  assert.equal(byRule["github-token"]?.line, 2);
  assert.equal(byRule["aws-access-key-id"]?.line, 3);
  assert.equal(byRule["private-key"]?.line, 4);
  assert.equal(byRule["stripe-secret-key"]?.line, 5);
  assert.equal(byRule["github-token"]?.column, "token = ".length + 1);
  assert.ok(findings.every(f => f.path === "config/app.env"));
});

test("generic credential assignment reports the value, not the key name", () => {
  const findings = scanText("a.txt", `client_secret: "${genericValue}"`);
  const generic = findings.find(f => f.ruleId === "generic-credential-assignment");
  assert.ok(generic);
  assert.equal(generic.column, `client_secret: "`.length + 1);
});

test("findings never contain the secret text", () => {
  const findings = scanText("x", [ghToken, awsKey, pemHeader, stripeKey].join("\n"));
  assert.ok(findings.length >= 4);
  const serialized = JSON.stringify(findings);
  for (const secret of [ghToken, awsKey, stripeKey, genericValue]) {
    assert.equal(serialized.includes(secret), false);
  }
  for (const f of findings) assert.equal(f.preview, `[redacted ${f.ruleId}]`);
});

test("fingerprints are stable SHA-512 prefixes and allowlists suppress exactly that value", () => {
  const first = scanText("a", ghToken)[0];
  assert.ok(first);
  assert.equal(first.fingerprint, secretFingerprint(ghToken));
  assert.equal(first.fingerprint.length, 32);
  assert.deepEqual(scanText("a", ghToken, { allowFingerprints: new Set([first.fingerprint]) }), []);
  const other = "gh" + "p_" + "b".repeat(36);
  assert.equal(scanText("a", other, { allowFingerprints: new Set([first.fingerprint]) }).length, 1);
});

test("clean text produces no findings", () => {
  assert.deepEqual(scanText("README.md", "Plain prose with password policy notes and short values: token=abc"), []);
});

test("scanFiles skips binary and oversized files with an explicit reason", () => {
  const binary = new Uint8Array([0x89, 0x50, 0x00, ...new TextEncoder().encode(ghToken)]);
  const big = new TextEncoder().encode("x".repeat(100) + ghToken);
  const result = scanFiles(
    [
      { path: "image.png", content: binary },
      { path: "big.txt", content: big },
      { path: "src/index.ts", content: `export const t = "${ghToken}";` },
    ],
    { maxFileBytes: 64 },
  );
  assert.deepEqual(result.skipped, [
    { path: "image.png", reason: "binary" },
    { path: "big.txt", reason: "too-large" },
  ]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0]?.path, "src/index.ts");
});

test("scanFiles accepts byte content and reports text files", () => {
  const result = scanFiles([{ path: "k.pem", content: new TextEncoder().encode(pemHeader) }]);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.findings[0]?.ruleId, "private-key");
});

test("assertPushClean passes clean text and reports skipped binary files without blocking", async () => {
  const { assertPushClean } = await import("./secret-scan.ts");
  const bin = new Uint8Array([0x89, 0x50, 0x00, 0x47]);
  assert.deepEqual(assertPushClean([{ path: "README.md", content: "hello" }, { path: "logo.png", content: bin }]), { skippedBinary: ["logo.png"] });
});

test("assertPushClean blocks on a finding and its error names the path and rule, never the value", async () => {
  const { assertPushClean, SecretPushBlockedError } = await import("./secret-scan.ts");
  const token = "gh" + "p_" + "a".repeat(36);
  try {
    assertPushClean([{ path: "ci/deploy.sh", content: `TOKEN=${token}\n` }]);
    assert.fail("expected the push to be blocked");
  } catch (error) {
    assert.ok(error instanceof SecretPushBlockedError);
    assert.equal(error.findings[0]?.path, "ci/deploy.sh");
    assert.equal(error.message.includes(token), false);
  }
});

test("assertPushClean blocks a text file too large to scan rather than passing it unchecked", async () => {
  const { assertPushClean } = await import("./secret-scan.ts");
  assert.throws(() => assertPushClean([{ path: "big.txt", content: "x".repeat(50) }], { maxFileBytes: 10 }), /too large to scan: big.txt/);
});
