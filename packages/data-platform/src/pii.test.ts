// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPii, redact } from "./pii.ts";

const kinds = (s: string) => detectPii(s).map((f) => f.kind);

test("detects email addresses with correct offsets", () => {
  const s = "contact: jane.doe+x@example.co.uk now";
  const [f] = detectPii(s);
  assert.equal(f.kind, "email");
  assert.equal(s.slice(f.start, f.end), "jane.doe+x@example.co.uk");
});

test("credit cards require a valid Luhn checksum", () => {
  assert.deepEqual(kinds("4111 1111 1111 1111"), ["credit_card"]);
  assert.deepEqual(kinds("4111-1111-1111-1112"), []);
});

test("IBAN requires a valid mod-97 checksum", () => {
  assert.deepEqual(kinds("GB82 WEST 1234 5698 7654 32"), ["iban"]);
  assert.ok(!kinds("GB82 WEST 1234 5698 7654 33").includes("iban"));
});

test("US SSN rejects reserved area/group/serial numbers", () => {
  assert.deepEqual(kinds("123-45-6789"), ["us_ssn"]);
  for (const bad of ["000-12-3456", "666-12-3456", "900-12-3456", "123-00-4567", "123-45-0000"]) {
    assert.ok(!kinds(bad).includes("us_ssn"), bad);
  }
});

test("IPv4 validates octet range and rejects leading zeros", () => {
  assert.deepEqual(kinds("host 192.168.1.10"), ["ip_address"]);
  assert.deepEqual(kinds("999.1.1.1"), []);
  assert.deepEqual(kinds("01.2.3.4"), []);
});

test("detects full-form IPv6 and ethereum wallets", () => {
  assert.deepEqual(kinds("2001:0db8:85a3:0000:0000:8a2e:0370:7334"), ["ip_address"]);
  assert.deepEqual(kinds("0x" + "a".repeat(40)), ["crypto_wallet"]);
  assert.deepEqual(kinds("BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ"), ["crypto_wallet"]); // all-uppercase bech32 is valid
});

test("detects compressed IPv6 and ignores look-alikes", () => {
  assert.deepEqual(kinds("2001:db8::1"), ["ip_address"]);
  assert.deepEqual(kinds("loopback ::1 ok"), ["ip_address"]);
  assert.equal(redact("peer fe80::8a2e:370:7334 up"), "peer <IP_ADDRESS> up");
  assert.deepEqual(kinds("::"), []);
  assert.deepEqual(kinds("a::b::c"), []);
  assert.deepEqual(kinds("12:30:45"), []);
});

test("clean strings produce no findings and redact is identity", () => {
  assert.deepEqual(detectPii("tool.search_v2"), []);
  assert.equal(redact("tool.search_v2"), "tool.search_v2");
  assert.equal(redact(""), "");
});

test("findings are sorted, non-overlapping, and redacted in place", () => {
  const s = "a@b.com and 4111111111111111 end";
  const f = detectPii(s);
  assert.equal(f.length, 2);
  assert.ok(f[0].end <= f[1].start);
  assert.equal(redact(s), "<EMAIL> and <CREDIT_CARD> end");
});

test("repeated calls are stable (global regex lastIndex reset)", () => {
  const s = "x@y.org";
  assert.deepEqual(detectPii(s), detectPii(s));
});

test("detects internationally grouped phone numbers, not short or dotted-version strings", () => {
  assert.equal(redact("call +44 20 7946 0958 now"), "call <PHONE> now");
  assert.equal(redact("+1 415-555-2671"), "<PHONE>");
  assert.deepEqual(kinds("+12 34 5"), []);
  assert.deepEqual(kinds("v1.2.3"), []);
});

test("redacts the whole IPv4-mapped IPv6 address, including the ::ffff: prefix", () => {
  assert.equal(redact("from ::ffff:192.168.1.1 ok"), "from <IP_ADDRESS> ok");
});

test("redacts the whole IPv6 address with an embedded IPv4 tail, not just the IPv4 part", () => {
  assert.equal(redact("nat64 64:ff9b::192.0.2.33 ok"), "nat64 <IP_ADDRESS> ok");
  assert.equal(redact("::1.2.3.4"), "<IP_ADDRESS>");
  assert.equal(redact("2001:db8::1.2.3.4%e0 x"), "<IP_ADDRESS> x");
});

test("redacts uncompressed IPv6 with IPv4 tail and zone ids; ignores over-long group chains", () => {
  assert.equal(redact("x 1:2:3:4:5:6:1.2.3.4 y"), "x <IP_ADDRESS> y");
  assert.equal(redact("fe80::1%eth0 up"), "<IP_ADDRESS> up");
  assert.equal(redact("1:2:3:4:5:6:7:8%en0"), "<IP_ADDRESS>");
  assert.equal(redact("1:2:3:4:5:6:7:8:9"), "1:2:3:4:5:6:7:8:9");
});

test("IPv4-mapped IPv6: zone id redacted, trailing dotted junk and sentence period handled", () => {
  assert.equal(redact("from ::ffff:1.2.3.4%eth0 ok"), "from <IP_ADDRESS> ok");
  assert.equal(redact("from 1:2:3:4:5:6:1.2.3.4%eth0 ok"), "from <IP_ADDRESS> ok");
  assert.equal(redact("ip ::ffff:1.2.3.4."), "ip <IP_ADDRESS>.");
  assert.equal(redact("fe80::1%eth0."), "<IP_ADDRESS>.");
});

test("IPv6 boundaries: brackets, ports, punctuation, case; rejects invalid octets and over-long compressed forms", () => {
  assert.equal(redact("[2001:db8::1]:443"), "[<IP_ADDRESS>]:443");
  assert.equal(redact("a 2001:db8::1, b"), "a <IP_ADDRESS>, b");
  assert.equal(redact("id=::1;"), "id=<IP_ADDRESS>;");
  assert.equal(redact("2001:DB8::ff00:42:8329"), "<IP_ADDRESS>");
  assert.equal(redact("1:2:3:4:5:6:7::"), "<IP_ADDRESS>");
  assert.equal(redact("x::ffff:999.1.1.1"), "x::ffff:999.1.1.1");
  assert.equal(redact("1:2:3:4:5:6:7:8::"), "1:2:3:4:5:6:7:8::");
});

test("no partial redaction of dotted versions or UUID tails", () => {
  assert.equal(redact("v1.2.3.4.5"), "v1.2.3.4.5");
  assert.equal(redact("ip 1.2.3.4."), "ip <IP_ADDRESS>.");
  assert.equal(redact("uuid 123e4567-e89b-12d3-a456-426614174000"), "uuid 123e4567-e89b-12d3-a456-426614174000");
  assert.equal(redact("415-555-2671"), "<PHONE>");
});

test("colon-separated non-IP values and trailing punctuation are handled", () => {
  assert.equal(redact("12:30:45"), "12:30:45");
  assert.equal(redact("mac 00:1a:2b:3c:4d:5e"), "mac 00:1a:2b:3c:4d:5e");
  assert.equal(redact("mail a@b.co."), "mail <EMAIL>.");
  assert.equal(redact("card 4111 1111 1111 1111."), "card <CREDIT_CARD>.");
  assert.equal(redact("GB82 WEST 1234 5698 7654 32"), "<IBAN>");
  assert.equal(redact("0x52908400098527886E0F7030069857D2E4169EE7"), "<CRYPTO_WALLET>");
});

test("credit card is found next to other digit groups", () => {
  assert.equal(redact("ref 12 4111111111111111"), "ref 12 <CREDIT_CARD>");
  assert.equal(redact("4111111111111111 99"), "<CREDIT_CARD> 99");
  assert.equal(redact("4111-1111-1111-1111 2024-01-05"), "<CREDIT_CARD> 2024-01-05");
  assert.equal(redact("4111111111111111 4111111111111111"), "<CREDIT_CARD> <CREDIT_CARD>");
  assert.deepEqual(kinds("41111111111111111"), []); // 17 digits, no group-aligned Luhn-valid window
});

test("credit cards: comma-separated, between groups, beside email, and Luhn-invalid runs", () => {
  assert.equal(redact("4111-1111-1111-1111, 5500 0000 0000 0004"), "<CREDIT_CARD>, <CREDIT_CARD>");
  assert.equal(redact("1234 4111 1111 1111 1111 5678"), "1234 <CREDIT_CARD> 5678");
  assert.equal(redact("a@b.co 4111111111111111"), "<EMAIL> <CREDIT_CARD>");
  assert.deepEqual(kinds("4111 1111 1111 1112"), []); // fails Luhn
});
test("lowercase IBAN is detected (mod-97 still validates)", () => {
  assert.equal(redact("iban gb82 west 1234 5698 7654 32"), "iban <IBAN>");
  assert.deepEqual(kinds("gb83 west 1234 5698 7654 32"), []); // bad checksum
});

test("redacts parenthesised area codes including the opening bracket", () => {
  assert.equal(redact("call (555) 123-4567 now"), "call <PHONE> now");
});

test("emails with non-ASCII letters are detected whole", () => {
  assert.equal(redact("contact joé@example.com now"), "contact <EMAIL> now");
  assert.equal(redact("mail user@bücher.de."), "mail <EMAIL>.");
  assert.equal(redact("mail user@example.xn--p1ai."), "mail <EMAIL>.");
});

test("space-separated SSNs are detected; mixed separators are not", () => {
  assert.equal(redact("ssn 123 45 6789."), "ssn <US_SSN>.");
  assert.deepEqual(kinds("123 45-6789"), []);
  assert.deepEqual(kinds("000 12 3456"), []);
});

test("digit runs longer than E.164 allows are not phone numbers", () => {
  assert.deepEqual(kinds("id 1234567890123456"), []);
  assert.deepEqual(kinds("tel 555-123-4567"), ["phone"]);
});

test("bare 12+ digit runs (epoch ms, build ids) are not phones; separated or + numbers still are", () => {
  assert.deepEqual(kinds("ts 1700000000000"), []);
  assert.deepEqual(kinds("build 20240105123045"), []);
  assert.deepEqual(kinds("tel 07911123456"), ["phone"]);
  assert.deepEqual(kinds("tel +447911123456"), ["phone"]);
});

test("trunk-prefixed national numbers grouped 3-4-4 are phones", () => {
  assert.deepEqual(kinds("tel 020 7946 0958"), ["phone"]);
  assert.deepEqual(kinds("tel 020-7946-0958"), ["phone"]);
  assert.deepEqual(kinds("2024 1234 5678"), []);
});

test("legacy bitcoin addresses require a valid Base58Check checksum", () => {
  assert.deepEqual(kinds("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2"), ["crypto_wallet"]);
  assert.deepEqual(kinds("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy"), ["crypto_wallet"]);
  assert.deepEqual(kinds("1abcdefghijkmnopqrstuvwxyzABC"), []); // right shape, bad checksum
  assert.deepEqual(kinds("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy"), ["crypto_wallet"]); // valid mainnet P2SH
  assert.deepEqual(kinds("3Rfn4GfvduqGcwBJYkroNE8MjqydujkVGZ"), []); // valid Base58Check but non-mainnet version byte
  assert.deepEqual(kinds("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3"), []); // one char off
});

test("validates bech32 checksum for bc1 wallets", () => {
  assert.deepEqual(kinds("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"), ["crypto_wallet"]);
  assert.deepEqual(kinds("bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0"), ["crypto_wallet"]); // bech32m (taproot)
  assert.deepEqual(kinds("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdp"), []); // bad checksum
  assert.deepEqual(kinds("bc1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ"), []); // mixed-case bech32 is invalid (BIP-173)
  assert.deepEqual(kinds("Bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"), []); // mixed-case hrp is invalid
});

test("bech32 constant must match witness version (v0 bech32, v1+ bech32m)", () => {
  assert.deepEqual(kinds("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwfp8ad9r"), []); // v0 with bech32m checksum is invalid (BIP-350)
  assert.deepEqual(kinds("bc1pqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7ruszzg3rysjjvfeg9yfzvla3"), []); // valid bech32m checksum but 41-byte program (max is 40); excluded by the 62-char regex bound
});

test("bech32m address with out-of-range witness version (>16) is rejected", () => {
  assert.deepEqual(kinds("bc1lppppppppppppppppppppppppppppppppqwje5f"), []); // valid bech32m checksum, version char 'l' = 31
});

test("all-uppercase bech32 address is valid (BIP-173) and redacted", () => {
  const addr = "BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ";
  assert.deepEqual(kinds(addr), ["crypto_wallet"]);
  assert.equal(redact(`pay ${addr} now`), "pay <CRYPTO_WALLET> now");
});

test("IPv4 with port or sentence period is redacted; version-like dotted runs are not", () => {
  assert.equal(redact("host 192.168.1.1:8080 up"), "host <IP_ADDRESS>:8080 up");
  assert.equal(redact("from 10.0.0.1."), "from <IP_ADDRESS>.");
  assert.equal(redact("id:1.2.3.4.5"), "id:1.2.3.4.5");
  assert.equal(redact("v1.2.3.4"), "v1.2.3.4");
});

test("formats adjacent to punctuation or labels are still redacted", () => {
  assert.equal(redact("amex 3782 822463 10005"), "amex <CREDIT_CARD>");
  assert.equal(redact("IBAN:GB82WEST12345698765432"), "IBAN:<IBAN>");
  assert.equal(redact("gb82west12345698765432"), "<IBAN>");
  assert.equal(redact("[2001:db8::1]:443"), "[<IP_ADDRESS>]:443");
  assert.equal(redact("mailto:me@x.com?subject=1"), "mailto:<EMAIL>?subject=1");
  assert.equal(redact("cards 4111111111111111,5500000000000004"), "cards <CREDIT_CARD>,<CREDIT_CARD>");
  assert.equal(redact("uuid 123e4567-e89b-12d3-a456-426614174000"), "uuid 123e4567-e89b-12d3-a456-426614174000");
});

test("tel: URIs, CIDR suffixes and US-formatted phones are redacted; MAC addresses are not", () => {
  assert.equal(redact("tel:+14155552671"), "tel:<PHONE>");
  assert.equal(redact("net 1.2.3.4/24"), "net <IP_ADDRESS>/24");
  assert.equal(redact("call (415) 555-2671"), "call <PHONE>");
  assert.equal(redact("+1 (415) 555-2671"), "<PHONE>");
  assert.equal(redact("mac 00:1A:2B:3C:4D:5E"), "mac 00:1A:2B:3C:4D:5E");
  assert.equal(redact("a@b.com,c@d.org"), "<EMAIL>,<EMAIL>");
});

test("separator consistency, length and case boundaries", () => {
  assert.equal(redact("ssn 123 45 6789"), "ssn <US_SSN>");
  assert.equal(redact("ssn 123-45 6789"), "ssn 123-45 6789"); // mixed separators are not an SSN
  assert.equal(redact("0x" + "a".repeat(41)), "0x" + "a".repeat(41)); // 41 hex digits is not a wallet
  assert.equal(redact("JOHN@EXAMPLE.COM"), "<EMAIL>");
  assert.equal(redact("a@b"), "a@b"); // no TLD
  assert.equal(redact("x@y.com."), "<EMAIL>.");
  assert.equal(redact("1.2.3.4/32"), "<IP_ADDRESS>/32");
  assert.equal(redact("at 12:34:56 on 2026-12-20"), "at 12:34:56 on 2026-12-20");
});

test("trailing punctuation, ranges, zone ids and bracketed IPv4 are handled", () => {
  assert.equal(redact("ssn 123-45-6789."), "ssn <US_SSN>.");
  assert.equal(redact("1.2.3.4-5.6.7.8"), "<IP_ADDRESS>-<IP_ADDRESS>");
  assert.equal(redact("email: a.b@c.co.uk;"), "email: <EMAIL>;");
  assert.equal(redact("+1-415-555-2671"), "<PHONE>");
  assert.equal(redact("fe80::1%eth0 x"), "<IP_ADDRESS> x");
  assert.equal(redact("time 1700000000000"), "time 1700000000000"); // epoch millis are not a phone
  assert.equal(redact("user@[1.2.3.4]"), "<EMAIL>"); // IP-literal domain: whole address redacted, local part must not leak
  assert.equal(redact("ip=::1"), "ip=<IP_ADDRESS>");
});

test("wallet checksums, mixed kinds and invalid octets", () => {
  assert.equal(redact("BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ"), "<CRYPTO_WALLET>"); // all-caps bech32 is valid
  assert.equal(redact("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy"), "<CRYPTO_WALLET>"); // P2SH
  assert.equal(redact("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"), "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"); // bad base58 checksum
  assert.equal(redact("a@b.com 1.2.3.4 ssn 123-45-6789"), "<EMAIL> <IP_ADDRESS> ssn <US_SSN>");
  assert.equal(redact("999.1.1.1"), "999.1.1.1");
  assert.equal(redact("user+tag@sub.example.com"), "<EMAIL>");
});

test("IPv4 with port is redacted; 5-octet versions and 13-digit timestamps are left alone", () => {
  assert.equal(redact("ver 10.0.0.1:8080"), "ver <IP_ADDRESS>:8080");
  assert.equal(redact("ip 1.2.3.4.5 x"), "ip 1.2.3.4.5 x");
  assert.equal(redact("ts 1700000000000"), "ts 1700000000000");
  assert.equal(redact("a@b.co,c@d.io"), "<EMAIL>,<EMAIL>");
});

test("back-to-back cards, one-letter TLD, mixed SSN separators and lowercase IBAN", () => {
  assert.equal(redact("4111 1111 1111 1111 4111 1111 1111 1111"), "<CREDIT_CARD> <CREDIT_CARD>");
  assert.equal(redact("x@y.z"), "x@y.z"); // TLD needs 2+ letters
  assert.equal(redact("ssn 123-45 6789"), "ssn 123-45 6789"); // separators must match
  assert.equal(redact("iban gb82west12345698765432"), "iban <IBAN>");
  assert.equal(redact("de89370400440532013000x"), "de89370400440532013000x"); // trailing word char blocks the IBAN
});

test("IBAN followed by a short word is still redacted", () => {
  assert.equal(redact("pay BE68 5390 0754 7034 now"), "pay <IBAN> now");
  assert.equal(redact("BE68 5390 0754 7034 abcd"), "<IBAN> abcd");
  assert.equal(redact("BE68539007547034 next"), "<IBAN> next");
  assert.equal(redact("BE68 5390 0754 7035 next"), "BE68 5390 0754 7035 next"); // bad checksum stays
});

test("two IBANs in one value and emails inside URLs are redacted independently", () => {
  assert.equal(redact("BE68 5390 0754 7034 and GB82WEST12345698765432 ok"), "<IBAN> and <IBAN> ok");
  assert.equal(redact("https://x.io/?e=bob@ex.com&y=1"), "https://x.io/?e=<EMAIL>&y=1");
});

test("IPv6 with zone id or brackets, and IBAN followed by digits or a hyphen suffix", () => {
  assert.equal(redact("fe80::1%eth0 x"), "<IP_ADDRESS> x");
  assert.equal(redact("[2001:db8::1]:443"), "[<IP_ADDRESS>]:443");
  assert.equal(redact("DE89 3704 0044 0532 0130 00 12"), "<IBAN> 12");
  assert.equal(redact("DE89 3704 0044 0532 0130 00-12"), "<IBAN>-12");
});

test("punctuation-adjacent values, CIDR suffix, version prefix and ranges of IPs", () => {
  assert.equal(redact("mail: <a@b.com>"), "mail: <<EMAIL>>");
  assert.equal(redact("a@b.com."), "<EMAIL>.");
  assert.equal(redact("1.2.3.4/24"), "<IP_ADDRESS>/24");
  assert.equal(redact("v1.2.3.4"), "v1.2.3.4");
  assert.equal(redact("1.2.3.4-5.6.7.8"), "<IP_ADDRESS>-<IP_ADDRESS>");
  assert.equal(redact("123e4567-e89b-12d3-a456-426614174000"), "123e4567-e89b-12d3-a456-426614174000"); // UUID
  assert.equal(redact("tel +1-415-555-2671, +44 20 7946 0958"), "tel <PHONE>, <PHONE>");
});

test("dashed cards, sentence-final SSN, multiline emails, IP with port and IP lists", () => {
  assert.equal(redact("4111-1111-1111-1111"), "<CREDIT_CARD>");
  assert.equal(redact("ssn 123-45-6789."), "ssn <US_SSN>.");
  assert.equal(redact("a@b.com\nc@d.com"), "<EMAIL>\n<EMAIL>");
  assert.equal(redact("jo@x.museum"), "<EMAIL>");
  assert.equal(redact("1.2.3.4:8080"), "<IP_ADDRESS>:8080");
  assert.equal(redact("ip 10.0.0.1, 10.0.0.2"), "ip <IP_ADDRESS>, <IP_ADDRESS>");
});

test("long email-like runs without a valid domain scan in linear time", () => {
  const t = Date.now();
  assert.equal(redact("x".repeat(50000) + "@a"), "x".repeat(50000) + "@a");
  assert.equal(redact("a".repeat(30000) + "@" + "b".repeat(30000)), "a".repeat(30000) + "@" + "b".repeat(30000));
  assert.ok(Date.now() - t < 1000);
  assert.equal(redact("x.y@z.com"), "<EMAIL>");
});

test("long colon runs do not cause quadratic IPv6 scanning", () => {
  const t = Date.now();
  const v = ":".repeat(20000);
  assert.equal(redact(v), v);
  assert.equal(redact("::1"), "<IP_ADDRESS>");
  assert.equal(redact("2001:db8::8a2e:370:7334"), "<IP_ADDRESS>");
  assert.ok(Date.now() - t < 1000);
});

test("long runs of digit groups stay fast and still find a trailing card", () => {
  const t = Date.now();
  for (const run of ["1 ".repeat(5000), "1-".repeat(5000), "+1" + " 1".repeat(5000)]) {
    detectPii(run); // must terminate promptly; findings in a pathological run are not asserted
  }
  assert.equal(redact("ok 4111 1111 1111 1111"), "ok <CREDIT_CARD>");
  assert.equal(redact("a@b.com " + "9 ".repeat(2000) + "x"), "<EMAIL> " + redact("9 ".repeat(2000) + "x"));
  assert.ok(Date.now() - t < 5000);
});

test("redact is idempotent: placeholders are not re-detected as personal data", () => {
  const s = "a@b.com 4111 1111 1111 1111 123-45-6789 10.0.0.1 2001:db8::1 +44 20 7946 0958 GB82 WEST 1234 5698 7654 32";
  const once = redact(s);
  assert.equal(detectPii(s).length, 7);
  assert.equal(redact(once), once);
});

test("short Luhn-valid digit runs are only cards for plausible issuers", () => {
  assert.equal(redact("order 20260101120000"), "order 20260101120000"); // timestamp that passes Luhn
  assert.equal(redact("4222222222222"), "<CREDIT_CARD>"); // 13-digit Visa
  assert.equal(redact("30569309025904"), "<CREDIT_CARD>"); // 14-digit Diners Club
  assert.equal(redact("imei 490154203237518"), "imei 490154203237518"); // 15-digit Luhn-valid IMEI
  assert.equal(redact("378282246310005"), "<CREDIT_CARD>"); // 15-digit Amex
  assert.equal(redact("id 123456789012345671"), "id 123456789012345671"); // 18-digit Luhn-valid snowflake-style id
  assert.equal(redact("id 1234567890123456785"), "id 1234567890123456785"); // 19-digit, leading 1
  assert.equal(redact("6212345678901234569"), "<CREDIT_CARD>"); // 19-digit UnionPay
});

test("skips Luhn-valid 16-digit ids without a card issuer prefix", () => {
  assert.equal(kinds("id 1000000000000008").includes("credit_card"), false);
  assert.equal(kinds("card 4111111111111111").includes("credit_card"), true);
});

test("16-digit Mastercard 2-series range boundaries", () => {
  assert.equal(redact("2221000000000009"), "<CREDIT_CARD>"); // 2221 start of 2-series
  assert.equal(redact("2720999999999004"), "<CREDIT_CARD>"); // 2720 end of 2-series
  assert.equal(redact("id 2800000000000008"), "id 2800000000000008"); // outside 2-series
  assert.equal(redact("id 2220000000000000"), "id 2220000000000000"); // just below 2221
  assert.equal(redact("id 2721000000000004"), "id 2721000000000004"); // just above 2720
  assert.equal(redact("id 2100000000000005"), "id 2100000000000005"); // below 2-series
  assert.equal(redact("id 9000000000000001"), "id 9000000000000001"); // no issuer
});

test("legacy 15-digit JCB and Diners 36 prefixes are detected as cards", () => {
  assert.equal(redact("213100000000001"), "<CREDIT_CARD>"); // 2131 legacy JCB
  assert.equal(redact("180000000000002"), "<CREDIT_CARD>"); // 1800 legacy JCB
  assert.equal(redact("36000000000008"), "<CREDIT_CARD>"); // 14-digit Diners 36
  assert.equal(redact("30000000000004"), "<CREDIT_CARD>"); // 14-digit Diners 300
});

test("short and long Luhn-valid runs with the wrong issuer prefix are not cards", () => {
  assert.equal(redact("id 5000000000005"), "id 5000000000005"); // 13 digits must start with 4
  assert.equal(redact("id 37000000000007"), "id 37000000000007"); // 14 digits: Amex prefix is only valid at 15
  assert.equal(redact("id 31000000000003"), "id 31000000000003"); // 14 digits outside Diners ranges
  assert.equal(redact("id 200000000000008"), "id 200000000000008"); // 15 digits without Amex/JCB prefix
  assert.equal(redact("id 10000000000000009"), "id 10000000000000009"); // 17 digits, leading 1
  assert.equal(redact("40000000000000006"), "<CREDIT_CARD>"); // 17 digits, Visa-style prefix
});

test("punctuation and ports adjacent to PII do not leak or extend the match", () => {
  assert.equal(redact("card 4111-1111-1111-1111."), "card <CREDIT_CARD>.");
  assert.equal(redact("ip 10.0.0.1:8080"), "ip <IP_ADDRESS>:8080");
  assert.equal(redact("iban: GB82WEST12345698765432."), "iban: <IBAN>.");
  assert.equal(redact("mail a@b.co."), "mail <EMAIL>.");
  assert.equal(redact("v1.2.3.4"), "v1.2.3.4"); // version string, not an IP
  assert.equal(redact("x 4111111111111111x"), "x 4111111111111111x"); // embedded in a word
});

test("delimiters around PII: brackets, commas, MAC addresses, out-of-range octets", () => {
  assert.equal(redact("ipv6 [2001:db8::1]:443"), "ipv6 [<IP_ADDRESS>]:443");
  assert.equal(redact("a@b.com,c@d.org"), "<EMAIL>,<EMAIL>");
  assert.equal(redact("ssn 123-45-6789"), "ssn <US_SSN>");
  assert.equal(redact("mac 00:1A:2B:3C:4D:5E"), "mac 00:1A:2B:3C:4D:5E"); // not an IPv6 address
  assert.equal(redact("ip 256.1.1.1"), "ip 256.1.1.1");
  assert.equal(redact("ts 1700000000000"), "ts 1700000000000");
});

test("large adversarial inputs scan in roughly linear time and still find trailing PII", () => {
  const filler = "1 ".repeat(20000);
  const start = performance.now();
  assert.ok(redact(filler + "a@b.com").endsWith("<EMAIL>"));
  for (const s of [":".repeat(20000), "a::".repeat(10000), "a.".repeat(10000) + "@b", "AB12 ".repeat(10000)]) redact(s);
  assert.ok(performance.now() - start < 10000, "pii scan too slow");
});

test("near-miss values are left alone", () => {
  assert.equal(redact("4111 1111 1111 1112"), "4111 1111 1111 1112"); // fails Luhn
  assert.equal(redact("123-45 6789"), "123-45 6789"); // inconsistent SSN separators
  assert.equal(redact("0x" + "a".repeat(41)), "0x" + "a".repeat(41)); // wallet one hex digit too long
  assert.equal(redact("ver 10.0.0.1."), "ver <IP_ADDRESS>."); // trailing sentence period
});

test("many findings in one value scan in roughly linear time", () => {
  const start = performance.now();
  const out = redact("a@b.com ".repeat(60000));
  assert.ok(out.startsWith("<EMAIL> <EMAIL>") && out.endsWith("<EMAIL> "));
  assert.ok(performance.now() - start < 5000, "overlap resolution too slow");
});

test("findings from later recognizers insert in position order, and earlier recognizers win overlaps", () => {
  // email (first recognizer) sits after the IPv4 (later recognizer) in the text; output must still be position-sorted
  const s = "host 10.0.0.1 mail a@b.com ssn 123-45-6789";
  const found = detectPii(s);
  assert.deepEqual(found.map((f) => f.kind), ["ip_address", "email", "us_ssn"]);
  assert.ok(found.every((f, i) => i === 0 || found[i - 1]!.end <= f.start));
  assert.equal(redact(s), "host <IP_ADDRESS> mail <EMAIL> ssn <US_SSN>");
  // an IPv4-shaped label inside an email domain is claimed by the email, not re-reported as an IP
  assert.deepEqual(kinds("x@1.2.3.4.example.com"), ["email"]);
});

test("common formatting variants are redacted with trailing punctuation preserved", () => {
  assert.equal(redact("card 4111-1111-1111-1111"), "card <CREDIT_CARD>");
  assert.equal(redact("iban DE89370400440532013000"), "iban <IBAN>");
  assert.equal(redact("iban DE89 3704 0044 0532 0130 00"), "iban <IBAN>");
  assert.equal(redact("ssn 123 45 6789"), "ssn <US_SSN>");
  assert.equal(redact("ip fe80::1%eth0"), "ip <IP_ADDRESS>");
  assert.equal(redact("mail John.Doe+tag@Example.COM."), "mail <EMAIL>.");
  assert.equal(redact("call +1 (415) 555-2671"), "call <PHONE>");
  assert.equal(redact("v1.2.3.4"), "v1.2.3.4"); // version string, not an address
});

test("delimiters and URI schemes adjacent to PII do not hide or swallow it", () => {
  assert.equal(redact("a@b.com,c@d.org"), "<EMAIL>,<EMAIL>");
  assert.equal(redact("tel:+442079460958"), "tel:<PHONE>");
  assert.equal(redact("ip [2001:db8::1]:443"), "ip [<IP_ADDRESS>]:443");
  assert.equal(redact("2001:db8::1."), "<IP_ADDRESS>.");
  assert.equal(redact("ip 10.0.0.1:8080"), "ip <IP_ADDRESS>:8080");
  assert.equal(redact("version 1.2.3.4.5"), "version 1.2.3.4.5");
});

test("crypto wallets, repeated findings, and empty input redact predictably", () => {
  assert.equal(redact(""), "");
  assert.deepEqual(detectPii(""), []);
  assert.equal(redact("a@b.com a@b.com"), "<EMAIL> <EMAIL>");
  assert.equal(redact(`eth 0x${"a".repeat(40)}`), "eth <CRYPTO_WALLET>");
  assert.equal(redact("btc 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"), "btc <CRYPTO_WALLET>");
  assert.equal(redact("btc bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"), "btc <CRYPTO_WALLET>");
  assert.equal(redact("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"), "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"); // bad checksum
});

test("taproot, P2SH, and uppercase-hex wallets are redacted; trailing punctuation and CIDR suffixes survive", () => {
  assert.equal(redact("bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297"), "<CRYPTO_WALLET>");
  assert.equal(redact("pay 3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy."), "pay <CRYPTO_WALLET>.");
  assert.equal(redact(`0x${"A".repeat(40)}`), "<CRYPTO_WALLET>");
  assert.equal(redact("net 1.2.3.4/24"), "net <IP_ADDRESS>/24");
  assert.equal(redact("::1"), "<IP_ADDRESS>");
});

test("non-PII identifiers (MAC, UUID, timestamp, dotted version with 5 parts) are left alone; zone ids and IBAN spacing are handled", () => {
  assert.equal(redact("mac 00:1a:2b:3c:4d:5e"), "mac 00:1a:2b:3c:4d:5e");
  assert.equal(redact("id 123e4567-e89b-12d3-a456-426614174000"), "id 123e4567-e89b-12d3-a456-426614174000");
  assert.equal(redact("at 2026-12-20T10:20:30"), "at 2026-12-20T10:20:30");
  assert.equal(redact("v 1.2.3.4.5"), "v 1.2.3.4.5");
  assert.equal(redact("ip fe80::1%eth0 z"), "ip <IP_ADDRESS> z");
  assert.equal(redact("iban gb82 west 1234 5698 7654 32"), "iban <IBAN>");
  assert.equal(redact("IP [2001:db8::1]:443"), "IP [<IP_ADDRESS>]:443");
});

test("invalid IPv4 octets and over-long IPv6 are not flagged; newline-separated and punctuated PII is", () => {
  assert.equal(redact("x 1.2.3.256"), "x 1.2.3.256");
  assert.equal(redact("ip 999.1.1.1"), "ip 999.1.1.1");
  assert.equal(redact("ip 1:2:3:4:5:6:7:8:9"), "ip 1:2:3:4:5:6:7:8:9");
  assert.equal(redact("u@x.com\nv@y.com"), "<EMAIL>\n<EMAIL>");
  assert.equal(redact("mail a@b.co.uk;"), "mail <EMAIL>;");
  assert.equal(redact("card 4111-1111-1111-1111."), "card <CREDIT_CARD>.");
  assert.equal(redact("ssn 123-45-6789"), "ssn <US_SSN>");
});

test("IPv4 with port/trailing dot, IPv4-mapped IPv6, and space-separated SSN are redacted; mixed-separator SSN and 5-part dotted ids are not", () => {
  assert.equal(redact("a 1.2.3.4."), "a <IP_ADDRESS>.");
  assert.equal(redact("ip 1.2.3.4:80"), "ip <IP_ADDRESS>:80");
  assert.equal(redact("::ffff:1.2.3.4"), "<IP_ADDRESS>");
  assert.equal(redact("ssn 123 45 6789"), "ssn <US_SSN>");
  assert.equal(redact("ssn 123-45 6789"), "ssn 123-45 6789");
  assert.equal(redact("1.2.3.4.5.6"), "1.2.3.4.5.6");
});

test("phone formats, CIDR suffix, trailing punctuation/dots, leading-zero octets and single-char TLDs behave as locked in", () => {
  assert.equal(redact("call +1 (415) 555-2671 now"), "call <PHONE> now");
  assert.equal(redact("(415) 555-2671"), "<PHONE>");
  assert.equal(redact("415-555-2671"), "<PHONE>");
  assert.equal(redact("1.2.3.4/24"), "<IP_ADDRESS>/24");
  assert.equal(redact("1.2.3.04"), "1.2.3.04");
  assert.equal(redact("a@b.c"), "a@b.c");
  assert.equal(redact("mail:joe@x.com,"), "mail:<EMAIL>,");
  assert.equal(redact("email JOE@EXAMPLE.COM."), "email <EMAIL>.");
  assert.equal(redact("ssn 123-45-6789x"), "ssn 123-45-6789x");
  assert.equal(redact("card 4111 1111 1111 1111 4111"), "card <CREDIT_CARD> 4111");
});

test("uppercase 0X-prefixed ethereum wallets are redacted", () => {
  assert.equal(redact("0X" + "a".repeat(40)), "<CRYPTO_WALLET>");
  assert.equal(redact("0X" + "a".repeat(41)), "0X" + "a".repeat(41));
});

test("EIP-55 mixed-case checksummed ethereum address is redacted inside punctuation", () => {
  assert.equal(redact("send to (0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed), thanks"), "send to (<CRYPTO_WALLET>), thanks");
});

test("adjacent cards, Luhn-invalid numbers, zero-width suffix and quoted local parts", () => {
  assert.equal(redact("4111 1111 1111 1111 4111 1111 1111 1111"), "<CREDIT_CARD> <CREDIT_CARD>");
  assert.equal(redact("id 4111111111111112"), "id 4111111111111112");
  assert.equal(redact("a@b.com​"), "<EMAIL>​");
  assert.equal(redact("fe80::1%eth0"), "<IP_ADDRESS>");
});

test("IPv6 in brackets with port, trailing compression and assignment context; version-prefixed dotted ids are kept", () => {
  assert.equal(redact("[::1]:80"), "[<IP_ADDRESS>]:80");
  assert.equal(redact("ip=::1"), "ip=<IP_ADDRESS>");
  assert.equal(redact("net 2001:db8::"), "net <IP_ADDRESS>");
  assert.equal(redact("v1.2.3.4"), "v1.2.3.4");
  assert.equal(redact("1.2.3.4.5"), "1.2.3.4.5");
});

test("uppercase-hex IPv6, comma-adjacent emails, punctuated SSN, dotted phone and IPv4 with port", () => {
  assert.equal(redact("2001:DB8::1"), "<IP_ADDRESS>");
  assert.equal(redact("a@b.com,c@d.org"), "<EMAIL>,<EMAIL>");
  assert.equal(redact("ssn:123-45-6789;"), "ssn:<US_SSN>;");
  assert.equal(redact("555.123.4567"), "<PHONE>");
  assert.equal(redact("1.2.3.4:8080"), "<IP_ADDRESS>:8080");
  assert.equal(redact("card 4111-1111-1111-1111x"), "card 4111-1111-1111-1111x");
});

test("trailing sentence dot, spaced IBAN, mixed-separator SSN, out-of-range IPv4 and IPv4-mapped IPv6", () => {
  assert.equal(redact("mail: JOHN.DOE+tag@Example.CO.UK."), "mail: <EMAIL>.");
  assert.equal(redact("GB82 WEST 1234 5698 7654 32"), "<IBAN>");
  assert.equal(redact("iban GB82WEST12345698765432."), "iban <IBAN>.");
  assert.equal(redact("ssn 123-45 6789"), "ssn 123-45 6789");
  assert.equal(redact("1.2.3.256"), "1.2.3.256");
  assert.equal(redact("::ffff:1.2.3.4"), "<IP_ADDRESS>");
});

test("IPv4 with trailing dot, CIDR and parentheses; leading-zero octets, short TLDs and 9-group IPv6 are kept", () => {
  assert.equal(redact("ip 1.2.3.4."), "ip <IP_ADDRESS>.");
  assert.equal(redact("1.2.3.4/24"), "<IP_ADDRESS>/24");
  assert.equal(redact("(1.2.3.4)"), "(<IP_ADDRESS>)");
  assert.equal(redact("2001:db8::1/64"), "<IP_ADDRESS>/64");
  assert.equal(redact("ssn 123 45 6789"), "ssn <US_SSN>");
  assert.equal(redact("01.02.03.04"), "01.02.03.04");
  assert.equal(redact("192.168.001.1"), "192.168.001.1");
  assert.equal(redact("a@b.c"), "a@b.c");
  assert.equal(redact("1:2:3:4:5:6:7:8:9"), "1:2:3:4:5:6:7:8:9");
});

test("international phone: sentence-final dot and surrounding parentheses do not leak digits or eat punctuation", () => {
  assert.equal(redact("call +44 20 7946 0958."), "call <PHONE>.");
  assert.equal(redact("(+44 20 7946 0958)"), "(<PHONE>)");
  assert.equal(redact("tel +1 (415) 555-2671"), "tel <PHONE>");
});

test("international phone: a letter glued to the end (extension marker) does not hide the number", () => {
  assert.equal(redact("+1-555-123-4567x12"), "<PHONE>x12");
  assert.equal(redact("+44 20 7946 0958ext"), "<PHONE>ext");
});

test("redact: mixed-case email, newline-terminated email, card followed by a stray group, and a tel: prefix", () => {
  assert.equal(redact("Email:JOHN@EXAMPLE.COM"), "Email:<EMAIL>");
  assert.equal(redact("a@b.com\nc"), "<EMAIL>\nc");
  assert.equal(redact("4111 1111 1111 1111 4111"), "<CREDIT_CARD> 4111");
  assert.equal(redact("tel:+14155552671"), "tel:<PHONE>");
  assert.equal(redact("ip 256.1.1.1 v1.2.3.4"), "ip 256.1.1.1 v1.2.3.4");
});

test("redact: zero-width characters inside an email address do not hide it", () => {
  assert.equal(redact("a​@b.com"), "<EMAIL>");
  assert.equal(redact("john⁠.doe@exam​ple.com"), "<EMAIL>");
  assert.equal(redact("a@b.com​"), "<EMAIL>​");
});

test("emails with an apostrophe in the local part are redacted whole, but surrounding quotes are kept", () => {
  assert.equal(redact("o'brien@example.com"), "<EMAIL>");
  assert.equal(redact("mail 'bob@example.com' now"), "mail '<EMAIL>' now");
});

test("emails with a trailing or doubled apostrophe in the local part are redacted whole", () => {
  assert.equal(redact("x'@example.com"), "<EMAIL>");
  assert.equal(redact("a''b@example.com"), "<EMAIL>");
  assert.equal(redact("'a@b.com'"), "'<EMAIL>'");
});

test("emails whose domain contains an underscore are redacted whole", () => {
  assert.equal(redact("a@sub_domain.example.com"), "<EMAIL>");
  assert.equal(redact("mail a@b_c.com now"), "mail <EMAIL> now");
});

test("emails written with a fullwidth or small commercial at sign are redacted", () => {
  assert.equal(redact("bob＠example.com"), "<EMAIL>");
  assert.equal(redact("mail bob﹫example.com now"), "mail <EMAIL> now");
});

test("emails whose domain uses an ideographic, fullwidth or halfwidth full stop are redacted", () => {
  assert.equal(redact("bob@example。com"), "<EMAIL>");
  assert.equal(redact("bob@example．com"), "<EMAIL>");
  assert.equal(redact("mail bob@mail｡example.com now"), "mail <EMAIL> now");
});

test("emails with an invisible format character inside the TLD are redacted", () => {
  assert.equal(redact("bob@example.c​om"), "<EMAIL>");
  assert.equal(redact("mail bob@example.co​.uk now"), "mail <EMAIL> now");
});

test("emails with special characters in the local part are redacted whole", () => {
  for (const local of ["a#b", "a{b}", "a|b", "a!b", "a*b", "a`b", "a^b", "a~b", "a$b"]) {
    assert.equal(redact(`${local}@example.com`), "<EMAIL>");
  }
  assert.equal(redact("mail a!b@x.com now"), "mail <EMAIL> now");
});

test("emails with & in the local part are redacted whole", () => {
  for (const local of ["a&b"]) {
    assert.equal(redact(`${local}@example.com`), "<EMAIL>");
  }
  assert.equal(redact("mail a&b@x.com now"), "mail <EMAIL> now");
});

test("emails after URL delimiters (/ ? =) keep the surrounding URL context", () => {
  assert.equal(redact("https://x.io/?e=a@b.com&y=1"), "https://x.io/?e=<EMAIL>&y=1");
  assert.equal(redact("https://x.io/u/a@b.com"), "https://x.io/u/<EMAIL>");
  assert.equal(redact("see ?mail=a@b.com"), "see ?mail=<EMAIL>");
});

test("emails followed directly by a hyphen are still redacted", () => {
  assert.equal(redact("bob@example.com-x"), "<EMAIL>-x");
  assert.equal(redact("mail bob@example.com- now"), "mail <EMAIL>- now");
});

test("emails with a quoted local part are redacted whole", () => {
  assert.equal(redact('"a b"@example.com'), "<EMAIL>");
  assert.equal(redact('mail "john doe"@x.com now'), "mail <EMAIL> now");
});

test("emails with an IP-literal domain are redacted whole", () => {
  assert.equal(redact("bob@[192.168.1.1]"), "<EMAIL>");
  assert.equal(redact("mail bob@[IPv6:2001:db8::1] now"), "mail <EMAIL> now");
});

test("fullwidth digits are folded so cards and SSNs are still redacted, offsets preserved", () => {
  assert.equal(redact("card \uff14\uff11\uff11\uff11 \uff11\uff11\uff11\uff11 \uff11\uff11\uff11\uff11 \uff11\uff11\uff11\uff11 ok"), "card <CREDIT_CARD> ok");
  assert.equal(redact("\uff11\uff12\uff13-\uff14\uff15-\uff16\uff17\uff18\uff19"), "<US_SSN>");
});

test("Unicode space and dash separators do not hide cards, SSNs or phone numbers", () => {
  assert.equal(redact("card 4111 1111 1111 1111 ok"), "card <CREDIT_CARD> ok");
  assert.equal(redact("4111　1111　1111　1111"), "<CREDIT_CARD>");
  assert.equal(redact("4111‑1111‑1111‑1111"), "<CREDIT_CARD>");
  assert.equal(redact("123–45–6789"), "<US_SSN>");
  assert.equal(redact("call ＋44 20 7946 0958 now"), "call <PHONE> now");
});

test("Arabic-Indic, Devanagari and Thai digits are folded so cards and SSNs are still redacted", () => {
  const card = "٤١١١ ١١١١ ١١١١ ١١١١";
  assert.equal(redact(`card ${card} ok`), "card <CREDIT_CARD> ok");
  assert.equal(redact("ssn १२३-४५-६७८९"), "ssn <US_SSN>");
  assert.equal(redact("ssn ๑๒๓-๔๕-๖๗๘๙"), "ssn <US_SSN>");
});

test("Khmer, Tibetan, Mongolian, Sinhala and Myanmar Shan digits are folded", () => {
  assert.equal(redact("ssn ១២៣-៤៥-៦៧៨៩"), "ssn <US_SSN>");
  assert.equal(redact("ssn ༡༢༣-༤༥-༦༧༨༩"), "ssn <US_SSN>");
  assert.equal(redact("ssn ᠑᠒᠓-᠔᠕-᠖᠗᠘᠙"), "ssn <US_SSN>");
  assert.equal(redact("ssn ෧෨෩-෪෫-෬෭෮෯"), "ssn <US_SSN>");
  assert.equal(redact("ssn ႑႒႓-႔႕-႖႗႘႙"), "ssn <US_SSN>");
});

test("Balinese, Javanese, Cham, Limbu, Vai and other BMP digit scripts are folded", () => {
  assert.equal(redact("ssn ᭑᭒᭓-᭔᭕-᭖᭗᭘᭙"), "ssn <US_SSN>");
  assert.equal(redact("ssn ꧑꧒꧓-꧔꧕-꧖꧗꧘꧙"), "ssn <US_SSN>");
  assert.equal(redact("ssn ꩑꩒꩓-꩔꩕-꩖꩗꩘꩙"), "ssn <US_SSN>");
  assert.equal(redact("ssn ᥇᥈᥉-᥆᥇-᥈᥉᥆᥇"), "ssn <US_SSN>");
  assert.equal(redact("ssn ꘡꘢꘣-꘤꘥-꘦꘧꘨꘩"), "ssn <US_SSN>");
});
