import { test } from "node:test";
import assert from "node:assert/strict";
import { CodeScanError, countByLevel, parseSarif, safeArtifactPath } from "./code-scanning.ts";

const sarif = (results: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({
  version: "2.1.0",
  runs: [{ tool: { driver: { name: "semgrep" } }, results, ...extra }],
});

test("normalizes results with rule, level, message, repository path and line", () => {
  const findings = parseSarif(sarif([
    { ruleId: "js.eval", level: "error", message: { text: "Avoid eval" }, locations: [{ physicalLocation: { artifactLocation: { uri: "src/./app.ts" }, region: { startLine: 12 } } }] },
    { ruleId: "style.tabs", level: "note", message: { text: "Use spaces" } },
  ]));
  assert.deepEqual(findings[0], { ruleId: "js.eval", level: "error", message: "Avoid eval", path: "src/app.ts", line: 12, tool: "semgrep" });
  assert.deepEqual(findings[1], { ruleId: "style.tabs", level: "note", message: "Use spaces", path: null, line: null, tool: "semgrep" });
  assert.deepEqual(countByLevel(findings), { none: 0, note: 1, warning: 0, error: 1 });
});

test("unknown levels default to warning and control characters are stripped from text", () => {
  const [f] = parseSarif(sarif([{ ruleId: "x", level: "fatal", message: { text: "bad\u0007text" } }]));
  assert.equal(f?.level, "warning");
  assert.equal(f?.message, "badtext");
});

test("artifact paths must stay inside the repository", () => {
  for (const uri of ["/etc/passwd", "../secrets.txt", "a/../../b", "C:\\x", "file:///etc/passwd", "https://example.com/x", "a\u0000b", ""]) {
    assert.equal(safeArtifactPath(uri), null, JSON.stringify(uri));
    assert.throws(() => parseSarif(sarif([{ ruleId: "x", message: { text: "m" }, locations: [{ physicalLocation: { artifactLocation: { uri } } }] }])), CodeScanError, JSON.stringify(uri));
  }
});

test("structural problems are refused: wrong version, no runs, bad JSON, too many results, oversized", () => {
  assert.throws(() => parseSarif(JSON.stringify({ version: "2.0.0", runs: [{}] })), CodeScanError);
  assert.throws(() => parseSarif(JSON.stringify({ version: "2.1.0", runs: [] })), CodeScanError);
  assert.throws(() => parseSarif("{"), CodeScanError);
  assert.throws(() => parseSarif("x".repeat(8 * 1024 * 1024 + 1)), CodeScanError);
  const many = Array.from({ length: 5001 }, () => ({ ruleId: "r", message: { text: "m" } }));
  assert.throws(() => parseSarif(sarif(many)), /exceeds 5000 results/);
});

test("invalid line numbers are dropped rather than trusted", () => {
  const [f] = parseSarif(sarif([{ ruleId: "x", level: "error", locations: [{ physicalLocation: { artifactLocation: { uri: "a.ts" }, region: { startLine: -4 } } }] }]));
  assert.equal(f?.line, null);
  assert.equal(f?.path, "a.ts");
});
