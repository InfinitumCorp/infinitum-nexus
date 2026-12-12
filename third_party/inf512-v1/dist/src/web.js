"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.sealGcm = sealGcm;
exports.openGcm = openGcm;
exports.hmacSha512 = hmacSha512;
exports.sha512 = sha512;
// WebCrypto path (browsers, Workers, Node). No XTS in WebCrypto: GCM only.
// Produces byte-identical GCM envelopes to node.ts.
const F = __importStar(require("./format.js"));
const s = globalThis.crypto.subtle;
const enc = new TextEncoder();
const cat = (...p) => {
    const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
    let i = 0;
    for (const x of p) {
        o.set(x, i);
        i += x.length;
    }
    return o;
};
const bs = (u) => u;
async function deriveKey(master, salt, info) {
    if (master.length !== F.MASTER_LEN)
        throw new F.Inf5Error("master key must be 64 bytes");
    const ikm = await s.importKey("raw", bs(master), "HKDF", false, ["deriveKey"]);
    return s.deriveKey({ name: "HKDF", hash: "SHA-512", salt: bs(salt), info: bs(enc.encode(info)) }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function sealGcm(master, info, pt, o = {}) {
    const salt = o.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(F.SALT_LEN));
    const nonce = o.nonce ?? globalThis.crypto.getRandomValues(new Uint8Array(F.GCM_NONCE_LEN));
    const h = F.header(F.ALG_GCM);
    const key = await deriveKey(master, salt, info);
    const ct = new Uint8Array(await s.encrypt({ name: "AES-GCM", iv: bs(nonce), additionalData: bs(cat(h, enc.encode(info))), tagLength: 128 }, key, bs(pt)));
    return cat(h, salt, nonce, ct); // WebCrypto appends the 16-byte tag
}
async function openGcm(master, info, env) {
    F.parseHeader(env);
    if (env[5] !== F.ALG_GCM)
        throw new F.Inf5Error("not a GCM envelope");
    if (env.length < F.HEADER_LEN + F.SALT_LEN + F.GCM_NONCE_LEN + F.GCM_TAG_LEN)
        throw new F.Inf5Error("short envelope");
    let o = F.HEADER_LEN;
    const salt = env.subarray(o, (o += F.SALT_LEN));
    const nonce = env.subarray(o, (o += F.GCM_NONCE_LEN));
    const key = await deriveKey(master, salt, info);
    try {
        return new Uint8Array(await s.decrypt({ name: "AES-GCM", iv: bs(nonce), tagLength: 128,
            additionalData: bs(cat(env.subarray(0, F.HEADER_LEN), enc.encode(info))) }, key, bs(env.subarray(o))));
    }
    catch {
        throw new F.Inf5Error("authentication failed");
    }
}
async function hmacSha512(key, data) {
    const k = await s.importKey("raw", bs(key), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
    return new Uint8Array(await s.sign("HMAC", k, bs(data)));
}
async function sha512(d) {
    return new Uint8Array(await s.digest("SHA-512", bs(d)));
}
