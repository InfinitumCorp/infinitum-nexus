import { test } from "node:test";
import assert from "node:assert/strict";
import { createPacket, privacyFilter } from "./packet.ts";
import { recordProvenance, verifyProvenance, packetDigest } from "./provenance.ts";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { PersonalSilo } from "./silo.ts";

test("packet starts captured with no redactions", () => {
  const p = createPacket("cid:user", "image/jpeg", "abc");
  assert.deepEqual(p.redactions, []);
  assert.equal(p.state, "captured");
});
test("two packets made in the same millisecond get distinct ids", () => {
  const a = createPacket("cid:user", "image/jpeg", "abc");
  const b = createPacket("cid:user", "image/jpeg", "abc");
  assert.notEqual(a.id, b.id);
  const silo = new PersonalSilo();
  silo.keep(a);
  silo.keep(b);
  assert.equal(silo.list("cid:user").length, 2);
});

test("privacy filter redacts email", () => {
  assert.equal(privacyFilter("body", "contact me at a@b.com").value, "contact me at [email]");
});

test("privacy filter redacts spaced phones", () => {
  assert.equal(privacyFilter("body", "call (555) 123-4567 or 555 123 4567").value, "call [phone] or [phone]");
});

test("privacy filter reports what it removed", () => {
  const r = privacyFilter("body", "a@b.com and 555 123 4567");
  assert.deepEqual(
    r.redactions.map((x) => x.kind),
    ["email", "phone"],
  );
});

test("packet digest is order sensitive and provenance verifies", async () => {
  const ledger = new Ledger();
  const signer = generateSigner();
  ledger.authorize(signer.publicKey);
  const p = createPacket("cid:user", "image/jpeg", "abc");
  assert.notEqual(packetDigest(p), packetDigest({ ...p, payload: { provenanceHash: "abd" } }));
  const recorded = await recordProvenance({ ledger, signer }, p);
  assert.match(recorded.provenanceRef ?? "", /^[0-9a-f]{64}$/);
  assert.deepEqual(await verifyProvenance(ledger, recorded.provenanceRef!, p), { ok: true });
  const changed = { ...p, payload: { provenanceHash: "changed" } };
  assert.deepEqual(await verifyProvenance(ledger, recorded.provenanceRef!, changed), { ok: false, reason: "digest_mismatch" });
});
