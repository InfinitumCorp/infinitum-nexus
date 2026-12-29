// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPii, redact } from "./pii.ts";

const kinds = (s: string) => detectPii(s).map((f) => f.kind);

test("detects emails and redacts them", () => {
  assert.deepEqual(kinds("mail bob@example.com now"), ["email"]);
  assert.equal(redact("mail bob@example.com now"), "mail <EMAIL> now");
});

test("credit card needs a valid Luhn checksum", () => {
  assert.deepEqual(kinds("4111 1111 1111 1111"), ["credit_card"]);
  assert.deepEqual(kinds("4111 1111 1111 1112"), []);
});

test("IBAN requires a valid mod-97 checksum", () => {
  assert.deepEqual(kinds("GB82 WEST 1234 5698 7654 32"), ["iban"]);
  assert.deepEqual(kinds("GB82 WEST 1234 5698 7654 33"), []);
});

test("IPv4 octets above 255 are rejected, valid IPv4 and IPv6 found", () => {
  assert.deepEqual(kinds("host 10.0.0.1"), ["ip_address"]);
  assert.deepEqual(kinds("host 999.1.1.1"), []);
  assert.deepEqual(kinds("2001:0db8:85a3:0000:0000:8a2e:0370:7334"), ["ip_address"]);
});

test("SSN rejects invalid area numbers", () => {
  assert.deepEqual(kinds("123-45-6789"), ["us_ssn"]);
  assert.deepEqual(kinds("666-45-6789"), []);
  assert.deepEqual(kinds("123-00-6789"), []);
});

test("crypto wallets are detected", () => {
  assert.deepEqual(kinds("0x" + "a".repeat(40)), ["crypto_wallet"]);
});

test("clean text yields no findings and redact is identity", () => {
  assert.deepEqual(detectPii("tool_call_search"), []);
  assert.equal(redact("tool_call_search"), "tool_call_search");
});

test("overlapping matches keep one finding and results are ordered", () => {
  const f = detectPii("a@b.co then 10.0.0.1");
  assert.deepEqual(f.map((x) => x.kind), ["email", "ip_address"]);
  assert.ok(f[0]!.start < f[1]!.start);
  assert.equal(redact("a@b.co then 10.0.0.1"), "<EMAIL> then <IP_ADDRESS>");
});
