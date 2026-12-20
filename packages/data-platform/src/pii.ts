// © Infinitum Corporation®. All rights reserved.
/**
 * Personal-data detection for string payload values, after the recognizer approach of
 * Microsoft Presidio (pattern recognizers plus validators to cut false positives).
 *
 * Contracts already forbid content fields by name. This catches personal data that slips
 * into an allowed field by value, e.g. an email address typed into a `tool` name. The
 * gateway rejects such events rather than storing them; `redact` exists for exports.
 */

import { createHash } from "node:crypto";

export type PiiKind = "email" | "phone" | "credit_card" | "us_ssn" | "iban" | "ip_address" | "crypto_wallet";

export interface PiiFinding {
  kind: PiiKind;
  start: number;
  end: number;
}

interface Recognizer {
  kind: PiiKind;
  re: RegExp;
  validate?: (m: string) => boolean;
  /** Custom span finder; replaces `re`/`validate` when present. */
  find?: (value: string) => Array<[number, number]>;
}

/**
 * Card numbers inside a longer run of digit groups ("ref 12 4111 1111 1111 1111"). A single greedy
 * regex match fails Luhn as a whole and drops the card, so try group-aligned windows, longest first.
 */
function findCards(value: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const run of value.matchAll(/(?<!\w)\d(?:[ -]?\d)*(?!\w)/g)) {
    const base = run.index ?? 0;
    const groups = [...run[0].matchAll(/\d+/g)].map((g) => [base + (g.index ?? 0), base + (g.index ?? 0) + g[0].length] as const);
    for (let i = 0; i < groups.length; i++) {
      let hit = -1;
      for (let j = Math.min(groups.length - 1, i + 18); j >= i && hit < 0; j--) {
        const text = value.slice(groups[i]![0], groups[j]![1]);
        if (/^(?:\d[ -]?){12,18}\d$/.test(text) && luhn(text)) hit = j;
      }
      if (hit >= 0) {
        out.push([groups[i]![0], groups[hit]![1]]);
        i = hit;
      }
    }
  }
  return out;
}

/** IBANs: the greedy match can swallow a trailing short word ("BE68 5390 0754 7034 next"); trim tokens until the checksum holds. */
function findIbans(value: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of value.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/gi)) {
    const start = m.index ?? 0;
    const text = m[0];
    const ends = [text.length];
    for (let k = text.length - 1; k > 0; k--) if (text[k] === " ") ends.push(k);
    for (const e of ends) {
      if (ibanOk(text.slice(0, e))) {
        out.push([start, start + e]);
        break;
      }
    }
  }
  return out;
}

function luhn(digits: string): boolean {
  const d = digits.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0 && issuerPlausible(d);
}

/** Short PANs only exist for a few issuers (13: legacy Visa; 14: Diners Club); otherwise a Luhn-valid 14-digit timestamp/id would be flagged. */
function issuerPlausible(d: string): boolean {
  if (d.length === 13) return d[0] === "4";
  if (d.length === 14) return /^(?:30[0-5]|3[689])/.test(d);
  if (d.length === 15) return /^(?:3[47]|2131|1800)/.test(d); // Amex, legacy JCB; Luhn-valid IMEIs are 15 digits too
  if (d.length >= 17) return /^[456]/.test(d); // 17-19 digit PANs (Visa, Maestro, UnionPay, Discover); Luhn-valid snowflake ids start with 1
  if (d.length === 16) return /^(?:[3-6]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/.test(d); // Mastercard 2-series (2221-2720), JCB, Visa, MC, Discover; rejects Luhn-valid ids starting 0/1/8/9
  return true;
}

function ibanOk(s: string): boolean {
  const v = s.replace(/\s/g, "").toUpperCase();
  if (v.length < 15 || v.length > 34) return false;
  const moved = v.slice(4) + v.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const code = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of code) rem = (rem * 10 + (c.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

/** Base58Check: decoded payload's trailing 4 bytes must equal the first 4 of double-SHA256 of the rest. */
function base58CheckOk(s: string): boolean {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of s) {
    const i = alphabet.indexOf(ch);
    if (i < 0) return false;
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  for (; n > 0n; n >>= 8n) bytes.unshift(Number(n & 0xffn));
  for (const ch of s) {
    if (ch !== "1") break;
    bytes.unshift(0);
  }
  if (bytes.length !== 25) return false;
  if (bytes[0] !== (s[0] === "1" ? 0x00 : 0x05)) return false; // mainnet P2PKH / P2SH version bytes
  const buf = Buffer.from(bytes);
  const sum = createHash("sha256").update(createHash("sha256").update(buf.subarray(0, 21)).digest()).digest();
  return buf.subarray(21).equals(sum.subarray(0, 4));
}

/** BIP-173 bech32 / BIP-350 bech32m checksum for `bc1...` addresses (single-case only). */
function bech32Ok(s: string): boolean {
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return false;
  const v = s.toLowerCase();
  if (v[3] === "q" && v.length !== 42 && v.length !== 62) return false; // v0 programs are 20 or 32 bytes
  const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  if (charset.indexOf(v[3]!) > 16) return false; // witness version is 0-16 (charset index of the first data char)
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  const values = [3, 3, 0, 2, 3]; // hrp "bc" expanded
  for (const ch of v.slice(3)) {
    const i = charset.indexOf(ch);
    if (i < 0) return false;
    values.push(i);
  }
  let chk = 1;
  for (const x of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ x;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= gen[i]!;
  }
  // BIP-350: witness v0 (`q`) must use bech32; v1+ must use bech32m.
  return chk === (v[3] === "q" ? 1 : 0x2bc830a3);
}

function cryptoWalletOk(m: string): boolean {
  if (/^[13]/.test(m)) return base58CheckOk(m);
  if (/^bc1/i.test(m)) return bech32Ok(m);
  return true; // 0x keeps the shape-only check
}

function ipv4Ok(s: string): boolean {
  return s.split(".").every((p) => Number(p) <= 255 && String(Number(p)) === p);
}

/** Compressed IPv6 (`::` once, at most 7 groups of 1-4 hex digits); rejects e.g. "::" alone or "a::b::c". */
function ipv6CompressedOk(s: string): boolean {
  const halves = s.split("::");
  if (halves.length !== 2) return false;
  const groups = halves.flatMap((h) => (h === "" ? [] : h.split(":")));
  return groups.length >= 1 && groups.length <= 7 && groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

/** Compressed IPv6 ending in a dotted IPv4 (the IPv4 part counts as two groups). */
function ipv6EmbeddedV4Ok(s: string): boolean {
  const i = s.lastIndexOf(":");
  return ipv4Ok(s.slice(i + 1)) && ipv6CompressedOk(s.slice(0, i + 1) + "0:0");
}

const RECOGNIZERS: Recognizer[] = [
  { kind: "email", re: /(?<![\p{L}\p{N}._%+!#$&*^`{|}~-])(?:"[^"\r\n]{1,64}"|(?:[\p{L}\p{N}\p{Cf}._%+!#$&*^`{|}~-]|(?<=[\p{L}\p{N}._%+!#$&*^`{|}~'-])')+)[@＠﹫](?:\[(?:IPv6:)?[0-9a-f:.]{2,45}\]|[\p{L}\p{N}\p{Cf}._。．｡-]+[.。．｡](?:xn--[a-z0-9-]{2,}|\p{L}(?:\p{Cf}*\p{L})+)(?![\p{L}\p{N}]))/giu }, // unicode-aware (invisible format chars such as U+200B inside the address do not hide it); punycode TLDs: "joé@example.com", "user@bücher.de"
  { kind: "credit_card", re: /(?!)/g, find: findCards },
  { kind: "us_ssn", re: /\b(?!000|666|9\d\d)\d{3}([- ])(?!00)\d{2}\1(?!0000)\d{4}\b/g },
  { kind: "iban", re: /(?!)/g, find: findIbans },
  { kind: "ip_address", re: /(?<![\w:])::[fF]{4}:(?:\d{1,3}\.){3}\d{1,3}(?!\w|\.\d)(?:%[\w-]+)?/g, validate: (m) => ipv4Ok(m.replace(/%.*$/, "").slice(7)) }, // IPv4-mapped
  { kind: "ip_address", re: /(?<![\w:])[0-9a-fA-F:]{0,39}::[0-9a-fA-F:]{0,39}?(?<=:)(?:\d{1,3}\.){3}\d{1,3}(?![\w.:])(?:%[\w-]+)?/g, validate: (m) => ipv6EmbeddedV4Ok(m.replace(/%.*$/, "")) }, // e.g. 64:ff9b::1.2.3.4
  { kind: "ip_address", re: /(?<![\w:])(?:[0-9a-fA-F]{1,4}:){6}(?:\d{1,3}\.){3}\d{1,3}(?![\w.:])(?:%[\w-]+)?/g, validate: (m) => ipv4Ok(m.replace(/%.*$/, "").slice(m.lastIndexOf(":") + 1)) }, // full form with IPv4 tail
  { kind: "ip_address", re: /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}\b(?!\.\d)/g, validate: ipv4Ok },
  { kind: "ip_address", re: /(?<![\w:])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![\w:])(?:%[\w-]+)?/g },
  { kind: "ip_address", re: /(?<![\w:])[0-9a-fA-F:]{0,39}::[0-9a-fA-F:]{0,39}(?![\w:])(?:%[\w-]+)?/g, validate: (m) => ipv6CompressedOk(m.replace(/%.*$/, "")) },
  { kind: "crypto_wallet", re: /\b(?:0[xX][a-fA-F0-9]{40}|bc1[a-z0-9]{25,59}|BC1[A-Z0-9]{25,59}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/g, validate: cryptoWalletOk },
  {
    kind: "phone", // E.164-style international numbers with arbitrary grouping, e.g. +44 20 7946 0958
    re: /(?<![\w.])\+\d{1,3}(?:[ .-]?(?:\(\d{1,4}\)|\d{1,4})){2,5}(?![\d_]|\.\w)/g, // balanced parens only; a sentence-final dot is not part of the number
    validate: (m) => {
      const n = m.replace(/\D/g, "").length;
      return n >= 8 && n <= 15;
    },
  },
  { kind: "phone", re: /(?<![\w.]|\w-)0\d{2,4}([ .-])\d{3,4}\1\d{3,4}(?![\w.])/g, validate: (m) => m.replace(/\D/g, "").length <= 11 }, // national trunk-prefixed, e.g. 020 7946 0958
  { kind: "phone", re: /(?<![\w.]|\w-)(?:\(\d{2,4}\)|\+?\d{1,3}[ .-]?\(?\d{2,4}\)?)[ .-]?\d{3}[ .-]?\d{2,4}(?:[ .-]?\d{2})?(?![\w.])/g, validate: (m) => { const n = m.replace(/\D/g, "").length; return n <= 15 && !(/^\d+$/.test(m) && n > 11); } }, // E.164 caps at 15 digits; longer runs are ids; bare 12+ digit runs are timestamps/ids
];

/** Code points of the digit zero for common BMP decimal-digit scripts (each script is ten consecutive code points). */
const DIGIT_ZEROS = [0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0xff10];
const NON_ASCII_DIGIT = new RegExp(`[${DIGIT_ZEROS.map((z) => `\\u${z.toString(16).padStart(4, "0")}-\\u${(z + 9).toString(16).padStart(4, "0")}`).join("")}]`, "g");

/**
 * Folds non-ASCII decimal digits (fullwidth, Arabic-Indic, Devanagari, Thai, ...), Unicode space separators (NBSP, ideographic space, ...), Unicode
 * dashes/minus and fullwidth plus to ASCII. One UTF-16 unit each, so offsets into the original string stay valid.
 */
function foldLookalikes(s: string): string {
  return s
    .replace(NON_ASCII_DIGIT, (c) => String(c.charCodeAt(0) - DIGIT_ZEROS.findLast((z) => z <= c.charCodeAt(0))!))
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    .replace(/[\u2010-\u2015\u2212\ufe63\uff0d]/g, "-")
    .replace(/\uff0b/g, "+");
}

export function detectPii(input: string): PiiFinding[] {
  const value = foldLookalikes(input); // lookalike digits/separators must not slip past the ASCII recognizers
  const out: PiiFinding[] = [];
  for (const r of RECOGNIZERS) {
    r.re.lastIndex = 0;
    const spans: Array<[number, number]> = r.find
      ? r.find(value)
      : [...value.matchAll(r.re)].filter((m) => !r.validate || r.validate(m[0])).map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
    for (const [start, end] of spans) {
      // Accepted findings stay disjoint and sorted, so an overlap check is a binary search, not a scan.
      let lo = 0;
      let hi = out.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (out[mid]!.start < start) lo = mid + 1;
        else hi = mid;
      }
      if ((lo > 0 && out[lo - 1]!.end > start) || (lo < out.length && out[lo]!.start < end)) continue; // earlier recognizers win overlaps
      out.splice(lo, 0, { kind: r.kind, start, end });
    }
  }
  return out;
}

/** Replaces each finding with `<KIND>`. */
export function redact(value: string): string {
  const findings = detectPii(value);
  let out = "";
  let at = 0;
  for (const f of findings) {
    out += value.slice(at, f.start) + `<${f.kind.toUpperCase()}>`;
    at = f.end;
  }
  return out + value.slice(at);
}
