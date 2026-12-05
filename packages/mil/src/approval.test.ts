import { test } from "node:test";
import assert from "node:assert/strict";
import { approveClaim, createClaim, isApproved, renderHeadline, reviseClaim, seal } from "./approval.ts";

const fixedClock = () => new Date("2026-12-05T00:00:00.000Z");

test("a new claim is unpublished and cannot be sealed", () => {
  const claim = createClaim("daemon-mil", "Ruggedised DAEMON for contested airspace.");
  assert.equal(claim.status, "unpublished");
  assert.equal(isApproved(claim), false);
  assert.throws(() => seal(claim), /not approved/);
  assert.match(renderHeadline(claim), /unapproved draft/);
});

test("the claim id is derived from the edition and the material", () => {
  const a = createClaim("eon-mil", "one");
  const b = createClaim("eon-mil", "two");
  assert.match(a.id, /^mil_eon-mil_[0-9a-f]{8}$/);
  assert.notEqual(a.id, b.id);
  assert.equal(createClaim("eon-mil", "one").id, a.id, "same material keeps the same id");
});

test("empty edition or material is rejected", () => {
  assert.throws(() => createClaim("", "text"), /edition is required/);
  assert.throws(() => createClaim("daemon-mil", "   "), /material is empty/);
});

test("an approved claim seals with the approver and hash", () => {
  const approved = approveClaim(createClaim("daemon-mil", "Copy."), "  A. Person ", fixedClock);
  assert.equal(approved.status, "approved");
  assert.equal(approved.approver, "A. Person");
  const s = seal(approved);
  assert.equal(s.approver, "A. Person");
  assert.equal(s.approvedAt, "2026-12-05T00:00:00.000Z");
  assert.match(s.materialSha256, /^[0-9a-f]{64}$/);
  assert.match(renderHeadline(approved), /approved by A\. Person/);
});

test("an unnamed approver does not approve", () => {
  assert.throws(() => approveClaim(createClaim("daemon-mil", "Copy."), "  "), /approver is required/);
});

test("re-approving by the same person is idempotent, by another throws", () => {
  const approved = approveClaim(createClaim("slug-mil", "Copy."), "A", fixedClock);
  assert.equal(approveClaim(approved, "A"), approved);
  assert.throws(() => approveClaim(approved, "B"), /already approved by A/);
});

test("editing approved material voids the seal", () => {
  const approved = approveClaim(createClaim("orbis-mil", "Original."), "A", fixedClock);
  // edit the text behind the seal's back, as a careless copy change would
  const edited = { ...approved, material: "Changed after sign-off." };
  assert.equal(approved.sealSha256 === undefined, false);
  assert.equal(isApproved(edited), false);
  assert.throws(() => seal(edited), /changed after approval/);
});

test("reviseClaim sends the claim back to draft and re-approval reseals it", () => {
  const approved = approveClaim(createClaim("pollen-mil", "Original."), "A", fixedClock);
  const draft = reviseClaim(approved, "Rewritten.");
  assert.equal(draft.status, "draft");
  assert.equal(draft.approver, undefined);
  assert.equal(draft.materialSha256, createClaim("x", "Rewritten.").materialSha256);
  assert.throws(() => seal(draft), /not approved/);
  assert.doesNotThrow(() => seal(approveClaim(draft, "B", fixedClock)));
  assert.throws(() => reviseClaim(draft, "  "), /material is empty/);
});
