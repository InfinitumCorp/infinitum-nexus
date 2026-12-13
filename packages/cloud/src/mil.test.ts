import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewMilShare } from "./mil.ts";
import { DriveError } from "./drive/errors.ts";

test("a standard share is unchanged and a MIL share needs a person", () => {
  assert.doesNotThrow(() => reviewMilShare(undefined, undefined));
  assert.doesNotThrow(() => reviewMilShare("standard", undefined));
  assert.doesNotThrow(() => reviewMilShare("mil", "op-1"));
  assert.throws(() => reviewMilShare("mil", undefined), (error: unknown) => error instanceof DriveError && error.status === 403);
  assert.throws(() => reviewMilShare("secret", "op-1"), (error: unknown) => error instanceof DriveError && error.status === 400);
});
