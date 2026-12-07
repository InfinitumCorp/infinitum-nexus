import { test } from "node:test";
import assert from "node:assert/strict";
import { masterKey, parseArgs } from "./move-cli.ts";

test("move CLI is a dry run unless --apply, and needs --all or --org", () => {
  assert.deepEqual(parseArgs(["--org", "org_1", "--org", "org_2"]), { orgIds: ["org_1", "org_2"], apply: false });
  assert.deepEqual(parseArgs(["--all", "--apply"]), { orgIds: "all", apply: true });
  assert.throws(() => parseArgs([]), /--all or one or more --org/);
  assert.throws(() => parseArgs(["--all", "--org", "x"]), /not both/);
  assert.throws(() => parseArgs(["--org"]), /Unknown argument/);
  assert.throws(() => parseArgs(["--force"]), /Unknown argument/);
});

test("move CLI takes a 64-byte (512-bit) or legacy 32-byte master key, canonical base64 only", () => {
  assert.equal(masterKey(Buffer.alloc(64, 3).toString("base64"), "Target").byteLength, 64);
  assert.equal(masterKey(Buffer.alloc(32, 3).toString("base64") + "\n", "Source").byteLength, 32);
  assert.throws(() => masterKey(Buffer.alloc(48, 3).toString("base64"), "Target"), /Target must be a canonical base64 64-byte/);
  assert.throws(() => masterKey("not base64!", "Target"), /64-byte/);
});
