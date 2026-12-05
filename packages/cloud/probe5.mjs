import { randomBytes } from "node:crypto";
import { decryptChunk, tagOverhead } from "./src/drive/crypto.ts";
import { Readable } from "node:stream";
import { encryptPlaintext, readAll } from "./src/drive/crypto.ts";
const dek = randomBytes(64); const salt = randomBytes(4);
const plain = Buffer.from("hello cloud ".repeat(200));
const enc = await readAll(encryptPlaintext(Readable.from([plain]), dek, salt, 1024, 0, true));
const body = enc.subarray(8);
const chunkLen = 1024 + 12 + tagOverhead(2);
try { console.log("chunk0", decryptChunk(dek, salt, 0, body.subarray(0, chunkLen)).length); } catch (e) { console.log("chunk0 FAIL", e.message); }
try { console.log("chunk1", decryptChunk(dek, salt, 1, body.subarray(chunkLen)).length); } catch (e) { console.log("chunk1 FAIL", e.message); }
console.log("chunk1 expected len", 2400 - 1024, "actual", body.length - chunkLen);
