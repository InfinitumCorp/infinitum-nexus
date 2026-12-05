import { randomBytes } from "node:crypto";
import { sealBytes, openBytes } from "@infinitum/if512";
const k1 = randomBytes(32), k2 = randomBytes(32);
const iv = randomBytes(12);
const sealed = sealBytes(Buffer.from("hello"), k1, k2, iv);
console.log("sealed len", sealed.length, "iv first", sealed.subarray(0,12).toString("hex"), "given iv", iv.toString("hex"));
console.log("open", openBytes(sealed, k1, k2).toString());
const sealed2 = sealBytes(Buffer.from("hello"), k1, k2, Buffer.from(iv));
console.log("sealed2 len", sealed2.length, "prefix iv equal:", sealed2.subarray(0,12).equals(iv));
try { console.log("open2", openBytes(sealed2, k1, k2).toString()); } catch (e) { console.log("open2 failed", e.message); }
