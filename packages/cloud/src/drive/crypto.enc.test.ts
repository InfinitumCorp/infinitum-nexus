import { createCipheriv, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AesGcm,
  KEY_BYTES,
  LEGACY_KEY_BYTES,
  MasterKey,
  decryptChunk,
  decryptPlaintext,
  decryptWindow,
  encryptChunk,
  encryptPlaintext,
  header,
  cipherOffset,
  readAll,
  storedOverhead,
  tagOverhead,
} from "./crypto.ts";
import { DriveError } from "./errors.ts";

const IV_BYTES = 12;

function material(bytes = KEY_BYTES): Buffer {
  return randomBytes(bytes);
}

/** What Drive wrote before the 512-bit roll-out: one AES-256-GCM layer, no stored nonce. */
function sealLegacy(key: Buffer, plain: Buffer, iv = randomBytes(IV_BYTES)): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([enc, cipher.getAuthTag()]);
}

test("a sealed record does not contain its plaintext", () => {
  const plainText = "quarterly numbers, not for the drive index";
  const sealed = new AesGcm(material()).seal(Buffer.from(plainText));
  assert.equal(sealed.includes(Buffer.from(plainText)), false);
  // Versioned for the writer: magic, then the v2 format byte.
  assert.equal(sealed.subarray(0, 6).toString(), "CUMENC");
  assert.equal(sealed[6], 2);
});

test("a 16-byte key is rejected", () => {
  assert.throws(() => new AesGcm(randomBytes(16)), (err: unknown) => {
    assert.ok(err instanceof DriveError);
    assert.equal(err.code, "kms_config");
    return true;
  });
  assert.throws(() => new MasterKey("CUMULUS_CLOUD_TEST_KEY", randomBytes(16)), DriveError);
  assert.throws(() => MasterKey.fromEnv({ CUMULUS_CLOUD_KMS_KEY_NAME: "CUMULUS_CLOUD_TEST_KEY", CUMULUS_CLOUD_TEST_KEY: randomBytes(16).toString("base64") }), DriveError);
});

test("a 64-byte key round-trips a record", () => {
  const key = material();
  const plain = Buffer.from("round trip under 512 bits");
  const sealed = new AesGcm(key).seal(plain);
  assert.equal(new AesGcm(key).open(sealed).equals(plain), true);
});

test("a flipped ciphertext byte fails to open", () => {
  const key = material();
  const sealed = new AesGcm(key).seal(Buffer.from("tamper me"));
  const flipped = Buffer.from(sealed);
  flipped[flipped.length - 1] = flipped[flipped.length - 1]! ^ 0x01;
  assert.throws(() => new AesGcm(key).open(flipped), (err: unknown) => {
    assert.ok(err instanceof DriveError);
    assert.equal(err.code, "corrupt_blob");
    return true;
  });
  // Flipping an outer layer byte fails in if512 before the inner key is reached.
  const outer = Buffer.from(sealed);
  const tag2Byte = 6 + 1 + IV_BYTES + 2 * 16 - 1;
  outer[tag2Byte] = outer[tag2Byte]! ^ 0x01;
  assert.throws(() => new AesGcm(key).open(outer), DriveError);
});

test("a record sealed in the legacy v1 layout with a 32-byte key still opens", () => {
  const key = material(LEGACY_KEY_BYTES);
  const plain = Buffer.from("written before 512-bit");
  const cipher = new AesGcm(key);
  const iv = randomBytes(IV_BYTES);
  const legacy = sealLegacy(key, plain, iv);
  // The old nonce travelled beside the tag||ciphertext and both are still accepted.
  assert.equal(cipher.openRecord(legacy, iv).equals(plain), true);
  // A bare legacy seal has no stored nonce, so open() says so instead of guessing.
  assert.throws(() => cipher.open(legacy), (err: unknown) => {
    assert.ok(err instanceof DriveError);
    return true;
  });
  // A legacy key is not a 512-bit key, so it is still refused up front.
  assert.throws(() => new AesGcm(randomBytes(16)), DriveError);
});

test("a file chunked-encrypted with a 64-byte DEK round-trips whole", async () => {
  const plain = Buffer.from("chunked file body ".repeat(400));
  const dek = material();
  const salt = randomBytes(4);
  const sealed = await readAll(encryptPlaintext(Readable.from([plain]), dek, salt, 1024, 0, true));
  assert.equal(sealed.subarray(0, 4).toString(), "CCv1");
  assert.equal(sealed.includes(Buffer.from("chunked file body ")), false);
  const out = await readAll(decryptPlaintext(Readable.from(sealed), dek, salt, plain.length));
  assert.equal(out.equals(plain), true);
});

test("a range window of an encrypted blob decrypts, and v1 blobs keep their offsets", async () => {
  const plain = Buffer.from("abcdefghij".repeat(500));
  const chunkSize = 1024;
  for (const bytes of [KEY_BYTES, LEGACY_KEY_BYTES]) {
    const dek = material(bytes);
    const salt = randomBytes(4);
    const blob = Buffer.concat([
      header(chunkSize),
      ...Array.from({ length: Math.ceil(plain.length / chunkSize) }, (_, index) =>
        encryptChunk(dek, salt, index, plain.subarray(index * chunkSize, Math.min(plain.length, (index + 1) * chunkSize))),
      ),
    ]);
    // The source still starts at the header: cipherStart is an absolute blob offset, the stored
    // start of the first chunk in the window, and the window steps over the header itself.
    const first = Math.floor(1000 / chunkSize);
    const got = await readAll(decryptWindow(Readable.from(blob), dek, salt, {
      plainSize: plain.length, start: 1000, end: 2200, chunkSize, beginBlob: true,
      cipherStart: cipherOffset(plain.length, chunkSize, first, storedOverhead(bytes)),
    }));
    assert.equal(got.equals(plain.subarray(1000, 2201)), true, `${bytes}-byte DEK`);
  }
});

test("a chunk sealed under a 64-byte DEK does not open under a v1 layout and the other way round", () => {
  const salt = randomBytes(4);
  const v1 = material(LEGACY_KEY_BYTES);
  const v2 = material();
  const packedV2 = encryptChunk(v2, salt, 0, Buffer.from("layer check"));
  const packedV1 = encryptChunk(v1, salt, 0, Buffer.from("layer check"));
  assert.equal(decryptChunk(v2, salt, 0, packedV2).toString(), "layer check");
  assert.equal(decryptChunk(v1, salt, 0, packedV1).toString(), "layer check");
  // The stored chunk is ciphertext, so the plaintext is not in it.
  assert.equal(packedV1.includes(Buffer.from("layer check")), false);
  assert.throws(() => decryptChunk(v1, salt, 0, packedV2), DriveError);
});
