import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { encryptChunk, decryptWindow, header, tagOverhead } from "./src/drive/crypto.ts";

const plain = Buffer.from("abcdefghij".repeat(500));
const chunkSize = 1024;
for (const bytes of [64, 32]) {
  const dek = randomBytes(bytes);
  const salt = randomBytes(4);
  const overhead = bytes === 64 ? tagOverhead(2) : tagOverhead(1);
  const blob = Buffer.concat([header(chunkSize), ...Array.from({ length: 5 }, (_, i) => encryptChunk(dek, salt, i, plain.subarray(i * chunkSize, Math.min(plain.length, (i + 1) * chunkSize))))]);
  const cipherStart = 8 + overhead;
  const out: Buffer[] = [];
  try {
    for await (const c of decryptWindow(Readable.from(blob), dek, salt, { plainSize: plain.length, start: 1000, end: 2200, chunkSize, beginBlob: true, cipherStart })) out.push(c as Buffer);
    console.log(bytes, "ok:", Buffer.concat(out).equals(plain.subarray(1000, 2201)));
  } catch (e) {
    console.log(bytes, "failed:", (e as Error).message);
  }
}
