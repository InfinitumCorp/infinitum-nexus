import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { cidSecretKeyFromEnv, secretBox } from "./secret-box.ts";

/** A 512-bit master key, the shape new deployments use. */
const master = () => randomBytes(64);

/** A v1 record exactly as the pre-512 writer laid it out: base64url(iv12|tag16|ct) under the raw key, owner as AAD. */
function v1Record(plain: string, owner: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(owner, "utf8"));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `sealed:v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url")}`;
}

describe("sealed secrets are 512-bit, two-layer, and owner-bound", () => {
  it("writes the v2 prefix, not v1, and keeps the plaintext out of the record", () => {
    const box = secretBox(master());
    const sealed = box.seal("JBSWY3DPEHPK3PXP", "cid_a");
    assert.match(sealed, /^sealed:v2:/);
    assert.ok(!sealed.startsWith("sealed:v1:"));
    assert.ok(!sealed.includes("JBSWY3DPEHPK3PXP"));
    assert.equal(box.open(sealed, "cid_a"), "JBSWY3DPEHPK3PXP");
  });

  it("carries two tags' worth of body: an if512 payload plus the owner layer", () => {
    // base64url(if512 body) \0 base64url(iv|tag|ct): both halves are long, the if512 one > iv+2 tags.
    const body = secretBox(master()).seal("x", "cid_a").slice("sealed:v2:".length);
    const [inner, outer, ...rest] = body.split("\0");
    assert.equal(rest.length, 0);
    assert.ok(Buffer.from(inner!, "base64").length > 12 + 16 * 2);
    assert.ok(Buffer.from(outer!, "base64url").length >= 12 + 16 + 1);
  });

  it("is fresh every time for the same plaintext and owner", () => {
    const box = secretBox(master());
    assert.notEqual(box.seal("same", "cid_a"), box.seal("same", "cid_a"));
  });

  it("does not open on a wrong owner, either layer", () => {
    const box = secretBox(master());
    const sealed = box.seal("JBSWY3DPEHPK3PXP", "cid_a");
    assert.throws(() => box.open(sealed, "cid_b"), "a copy onto another account must not open");
    const body = sealed.slice("sealed:v2:".length);
    const [inner, outer] = body.split("\0");
    assert.throws(() => box.open(`sealed:v2:${inner}\0${outer!.replace(/^./, (ch) => (ch === "A" ? "B" : "A"))}`, "cid_a"), "owner layer");
    assert.throws(() => box.open(`sealed:v2:${inner!.replace(/^./, (ch) => (ch === "A" ? "B" : "A"))}\0${outer}`, "cid_a"), "512-bit layer");
  });

  it("fails on a flipped byte in either half", () => {
    const box = secretBox(master());
    const sealed = box.seal("JBSWY3DPEHPK3PXP", "cid_a");
    const [inner, outer] = sealed.slice("sealed:v2:".length).split("\0");
    const flip = (s: string) => {
      const bytes = Buffer.from(s, "base64url");
      const i = Math.floor(bytes.length / 2);
      bytes[i] = bytes[i]! ^ 0x01;
      return bytes.toString("base64url");
    };
    assert.throws(() => box.open(`sealed:v2:${flip(inner!)}\0${outer}`, "cid_a"));
    assert.throws(() => box.open(`sealed:v2:${inner}\0${flip(outer!)}`, "cid_a"));
  });

  it("rejects a tampered body shape", () => {
    const box = secretBox(master());
    assert.throws(() => box.open("sealed:v2:only-one-half", "cid_a"), /malformed/);
    assert.throws(() => box.open("sealed:v2:a\0b\0c", "cid_a"), /malformed/);
  });

  it("a 16-byte master key is rejected; 32 and 64 are accepted", () => {
    assert.throws(() => secretBox(randomBytes(16)), /32 bytes \(legacy\) or 64 bytes/);
    assert.throws(() => secretBox(randomBytes(48)), /32 bytes \(legacy\) or 64 bytes/);
    assert.doesNotThrow(() => secretBox(randomBytes(32)));
    assert.doesNotThrow(() => secretBox(master()));
  });

  it("a 32-byte key keeps writing v1 and stays readable", () => {
    const box = secretBox(randomBytes(32));
    const sealed = box.seal("JBSWY3DPEHPK3PXP", "cid_a");
    assert.match(sealed, /^sealed:v1:/);
    assert.equal(box.open(sealed, "cid_a"), "JBSWY3DPEHPK3PXP");
  });

  it("a hard-coded v1 record under its 32-byte key still opens and is not mistaken for v2", () => {
    const key = randomBytes(32);
    const record = v1Record("OLDSECRET23456", "cid_a", key);
    const box = secretBox(key);
    assert.match(record, /^sealed:v1:/);
    assert.equal(box.open(record, "cid_a"), "OLDSECRET23456");
    assert.equal(box.isPlain(record), false, "a v1 record is sealed, so it is not re-sealed over");
    assert.throws(() => box.open(record, "cid_b"), "the owner binding predates v2 and still holds");
    assert.throws(() => secretBox(randomBytes(32)).open(record, "cid_a"), "a different key is a different box");
  });

  it("a keyless box treats v2 records as sealed, not as plaintext", () => {
    const sealed = secretBox(master()).seal("x", "cid_a");
    assert.equal(secretBox(master()).isPlain(sealed), false);
  });

  it("CID_SECRET_KEY accepts 64 bytes as well as legacy 32, and nothing else", () => {
    const wide = randomBytes(64);
    assert.deepEqual(cidSecretKeyFromEnv({ CID_SECRET_KEY: wide.toString("base64") }), wide);
    assert.throws(() => cidSecretKeyFromEnv({ CID_SECRET_KEY: randomBytes(16).toString("base64") }), /32 bytes \(legacy\) or 64 bytes/);
    const sealed = secretBox(cidSecretKeyFromEnv({ CID_SECRET_KEY: wide.toString("base64") })!).seal("x", "cid_a");
    assert.match(sealed, /^sealed:v2:/);
  });
});
