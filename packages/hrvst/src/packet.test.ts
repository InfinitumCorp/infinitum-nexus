import { test } from "node:test";
import assert from "node:assert/strict";
import { createPacket, privacyFilter } from "./packet.ts";
import { PersonalSilo } from "./silo.ts";

test("packet is filtered", () => {
  const p = createPacket("cid:user", "image/jpeg", "abc");
  assert.equal(p.filtered, true);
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
  assert.equal(privacyFilter("contact me at a@b.com"), "contact me at [email]");
});

test("privacy filter redacts spaced phones", () => {
  assert.equal(privacyFilter("call (555) 123-4567 or 555 123 4567"), "call [phone] or [phone]");
});
