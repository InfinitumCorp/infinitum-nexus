import { randomBytes } from "node:crypto";
import { encryptChunk, decryptChunk, tagOverhead } from "./src/drive/crypto.ts";
const dek = randomBytes(64); const salt = randomBytes(4);
const p = Buffer.from("layer check");
const sealed = encryptChunk(dek, salt, 0, p);
console.log("len", sealed.length, "expect", p.length + 12 + tagOverhead(2));
try { console.log("ok:", decryptChunk(dek, salt, 0, sealed).toString()); } catch (e) { console.log("FAIL", e.message); }
