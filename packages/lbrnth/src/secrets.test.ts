import { test } from "node:test";
import assert from "node:assert/strict";
import { Labyrinth, MemoryStorage } from "./index.ts";
import type { LabyrinthOptions } from "./index.ts";
import { putSecret, SECRET_VALUE_MAX_BYTES, SECRETS_PER_REPOSITORY, validSecretName, validSecretValue } from "./secrets.ts";
import type { StoredSecret } from "./secrets.ts";

const T0 = Date.parse("2026-12-03T06:00:00Z");

function setup() {
  const now = { value: T0 };
  const opts: LabyrinthOptions = {
    storage: new MemoryStorage(),
    limits: {},
    entitled: (_id, product) => product === "LBRNTH",
    can: (_cid, product) => product === "LBRNTH",
    canProvision: () => true,
    clock: () => new Date(now.value),
  };
  const lab = new Labyrinth(opts);
  lab.createOrganization("alice", "client-a", "Client A");
  lab.createOrganization("bob", "client-b", "Client B");
  lab.setMember("alice", "client-a", "wendy", "writer");
  lab.setMember("alice", "client-a", "rita", "reader");
  const repo = lab.createRepository("alice", "client-a", "core");
  return { lab, repo, now };
}

const secret = (name: string, value = "v", at = T0): StoredSecret => ({ name, value, updatedAt: new Date(at).toISOString() });

test("names are upper-case identifiers, never reserved, and values are bounded text", () => {
  assert.equal(validSecretName("DEPLOY_TOKEN"), "DEPLOY_TOKEN");
  assert.equal(validSecretName("_X1"), "_X1");
  for (const bad of ["deploy", "1ABC", "A-B", "", "A".repeat(101), 7, "GITHUB_TOKEN", "LABYRINTH_KEY", "LBRNTH_X", "CI"]) {
    assert.throws(() => validSecretName(bad), /Secret names|reserved/, String(bad));
  }
  assert.equal(validSecretName("CIPHER_KEY"), "CIPHER_KEY", "only the exact name CI is reserved");
  assert.equal(validSecretValue("x"), "x");
  assert.throws(() => validSecretValue(""), /required/);
  assert.throws(() => validSecretValue(42), /required/);
  assert.throws(() => validSecretValue("a\u0000b"), /NUL/);
  assert.throws(() => validSecretValue("é".repeat(SECRET_VALUE_MAX_BYTES)), /at most/, "the limit counts UTF-8 bytes");
});

test("a secret is written, replaced and deleted by administrators; listings show names only", () => {
  const { lab, repo } = setup();
  const written = lab.setSecret("alice", "client-a", repo.id, "DEPLOY_TOKEN", "first-value");
  assert.deepEqual(Object.keys(written), ["name", "updatedAt"]);
  assert.equal(written.name, "DEPLOY_TOKEN");
  lab.setSecret("alice", "client-a", repo.id, "DEPLOY_TOKEN", "second-value");
  lab.setSecret("alice", "client-a", repo.id, "API_KEY", "k");
  const listed = lab.secrets("rita", "client-a", repo.id);
  assert.deepEqual(listed.map(s => s.name), ["API_KEY", "DEPLOY_TOKEN"]);
  assert.equal(JSON.stringify(listed).includes("second-value"), false, "values are never listed");
  assert.equal(JSON.stringify(lab.repositories("rita", "client-a")).includes("second-value"), false);
  assert.deepEqual(lab.deleteSecret("alice", "client-a", repo.id, "API_KEY"), { name: "API_KEY" });
  assert.deepEqual(lab.secrets("alice", "client-a", repo.id).map(s => s.name), ["DEPLOY_TOKEN"]);
  assert.throws(() => lab.deleteSecret("alice", "client-a", repo.id, "API_KEY"), /Secret not found/);
});

test("writers and readers cannot change secrets, and the audit log never holds a value", () => {
  const { lab, repo } = setup();
  lab.setSecret("alice", "client-a", repo.id, "DEPLOY_TOKEN", "super-secret-value-123");
  assert.throws(() => lab.setSecret("wendy", "client-a", repo.id, "OTHER", "x"), { code: "forbidden" });
  assert.throws(() => lab.deleteSecret("wendy", "client-a", repo.id, "DEPLOY_TOKEN"), { code: "forbidden" });
  assert.throws(() => lab.secrets("nobody", "client-a", repo.id), { code: "forbidden" });
  const audit = JSON.stringify(lab.audit("alice", "client-a"));
  assert.match(audit, /secret\.set:DEPLOY_TOKEN/);
  assert.equal(audit.includes("super-secret-value-123"), false);
});

test("another organization cannot read or write a repository's secrets", () => {
  const { lab, repo } = setup();
  lab.setSecret("alice", "client-a", repo.id, "DEPLOY_TOKEN", "a-only");
  assert.throws(() => lab.secrets("bob", "client-b", repo.id), { code: "not_found" });
  assert.throws(() => lab.setSecret("bob", "client-b", repo.id, "DEPLOY_TOKEN", "b"), { code: "not_found" });
  assert.deepEqual(lab.secrets("alice", "client-a", repo.id).map(s => s.name), ["DEPLOY_TOKEN"]);
});

test("the per-repository cap refuses new names but still lets an existing name be replaced", () => {
  let list: StoredSecret[] | undefined;
  for (let i = 0; i < SECRETS_PER_REPOSITORY; i++) list = putSecret(list, secret(`S_${i}`));
  assert.equal(list!.length, SECRETS_PER_REPOSITORY);
  assert.throws(() => putSecret(list, secret("ONE_MORE")), /at most/);
  assert.equal(putSecret(list, secret("S_0", "new")).length, SECRETS_PER_REPOSITORY);
});
