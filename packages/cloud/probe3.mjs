import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { encryptPlaintext, decryptPlaintext, readAll } from "./src/drive/crypto.ts";
const dek = randomBytes(64); const salt = randomBytes(4);
const plain = Buffer.from("hello cloud ".repeat(200));
const enc = await readAll(encryptPlaintext(Readable.from([plain]), dek, salt, 1024, 0, true));
console.log("plain", plain.length, "enc", enc.length, "header", enc.subarray(0,8).toString("hex"));
const chunkLen = 1024 + 12 + 32;
console.log("expected chunk2 start len", chunkLen, "actual first chunk len", 8 + chunkLen);
const body = enc.subarray(8);
console.log("chunk0 len", chunkLen, "chunk1 len", body.length - chunkLen);
try { const out = await readAll(decryptPlaintext(Readable.from(enc), dek, salt, plain.length)); console.log("ok", out.length); } catch (e) { console.log("FAIL", e.message); }
