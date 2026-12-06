// The encrypted upload path end to end without a server: two parts uploaded out of order, then the
// assembled blob fully decrypted. A failure here is the CI "encrypts at rest" assertion.
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { Readable } from "node:stream";
import { encryptChunk, decryptPlaintext, header, newFileKey, tagOverhead } from "./src/drive/crypto.ts";

const chunkSize = 1024;
const partSize = 1024;
const marker = `enc-${randomUUID()}`;
const payload = Buffer.from(marker + "x".repeat(2500));
const key = newFileKey({ wrap: (d: Buffer) => d.toString("base64") } as never)!;

const chunkStart = (part: number) => (part - 1) * (partSize / chunkSize);
const parts = [
  { number: 2, body: payload.subarray(partSize, partSize * 2) },
  { number: 1, body: payload.subarray(0, partSize) },
  { number: 3, body: payload.subarray(partSize * 2) },
];
const stored: Record<number, Buffer> = {};
for (const part of parts) {
  const from = chunkStart(part.number);
  const pieces = [header(chunkSize)];
  for (let i = 0; i < Math.ceil(part.body.length / chunkSize); i++) {
    pieces.push(encryptChunk(key.dek, key.salt, from + i, part.body.subarray(i * chunkSize, (i + 1) * chunkSize)));
  }
  stored[part.number] = Buffer.concat(pieces);
}

// Assemble in part order and decrypt whole.
const blob = Buffer.concat([stored[1]!.subarray(8), stored[2]!.subarray(8), stored[3]!.subarray(8)]);
const whole = Buffer.concat([header(chunkSize), blob]);
const out: Buffer[] = [];
for await (const c of decryptPlaintext(Readable.from(whole), key.dek, key.salt, payload.length)) out.push(c as Buffer);
const got = Buffer.concat(out);
console.log("marker", marker);
console.log("size ok:", got.length === payload.length, got.length, payload.length);
console.log("equal:", got.equals(payload));
console.log("sha ok:", createHash("sha256").update(got).digest("hex") === createHash("sha256").update(payload).digest("hex"));