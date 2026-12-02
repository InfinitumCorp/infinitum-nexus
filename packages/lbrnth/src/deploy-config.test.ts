import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const deployDir = fileURLToPath(new URL("../../../deploy/labyrinth/", import.meta.url));
const read = (name: string) => readFileSync(deployDir + name, "utf8").replace(/\r\n/g, "\n");

const composeVars = (): Set<string> => new Set([...read("compose.yaml").matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]!));

const exampleEntries = (): Map<string, string> => {
  const entries = new Map<string, string>();
  for (const line of read("environment.example").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) entries.set(m[1]!, m[2]!);
  }
  return entries;
};

test("deploy/labyrinth: every variable compose.yaml reads is documented in environment.example", () => {
  const documented = exampleEntries();
  const missing = [...composeVars()].filter((name) => !documented.has(name));
  assert.deepEqual(missing, [], `environment.example is missing: ${missing.join(", ")}`);
});

test("deploy/labyrinth: environment.example carries no secret, entitlement or HRVST host values", () => {
  const entries = exampleEntries();
  for (const name of ["LBRNTH_MASTER_KEY", "LBRNTH_ENTITLED_ORGS", "HRVST_USAGE_ENDPOINT"]) {
    assert.ok(entries.has(name), `${name} should be documented`);
    assert.equal(entries.get(name), "", `${name} must stay empty in the example`);
  }
});

test("deploy/labyrinth: HRVST usage stays off unless the operator sets an endpoint", () => {
  assert.match(read("compose.yaml"), /HRVST_USAGE_ENDPOINT: \$\{HRVST_USAGE_ENDPOINT:-\}/);
});
