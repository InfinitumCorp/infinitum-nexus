"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Inf5Error = exports.FORMAT_ID = exports.MASTER_LEN = exports.MAC_LEN = exports.XTS_MIN_LEN = exports.XTS_TWEAK_LEN = exports.GCM_TAG_LEN = exports.GCM_NONCE_LEN = exports.SALT_LEN = exports.HEADER_LEN = exports.KDF_HKDF_SHA512 = exports.ALG_XTS = exports.ALG_GCM = exports.VERSION = exports.MAGIC = void 0;
exports.header = header;
exports.infoString = infoString;
exports.parseHeader = parseHeader;
// inf512-v1 envelope layout (FROZEN once pushed).
//
// Header (8 bytes): "INF5" | version(1)=0x01 | alg(1) | kdf(1)=0x01 | flags(1)=0x00
// alg: 0x01 = AES-256-GCM, 0x02 = AES-256-XTS (512-bit key) + HMAC-SHA-512
// kdf: 0x01 = HKDF-SHA-512
//
// GCM: header | salt(32) | nonce(12) | ciphertext | tag(16)
//      AAD = header || utf8(info)
//      key = HKDF-SHA-512(master, salt, info, 32)
// XTS: header | salt(32) | tweak(16) | ciphertext(len>=16) | mac(64)
//      okm = HKDF-SHA-512(master, salt, info, 128): xtsKey=okm[0..64), macKey=okm[64..128)
//      xtsKey halves must differ. mac = HMAC-SHA-512(macKey, header||salt||tweak||ct||utf8(info))
//      verified (constant time) BEFORE decryption.
exports.MAGIC = new Uint8Array([0x49, 0x4e, 0x46, 0x35]); // "INF5"
exports.VERSION = 1;
exports.ALG_GCM = 1;
exports.ALG_XTS = 2;
exports.KDF_HKDF_SHA512 = 1;
exports.HEADER_LEN = 8;
exports.SALT_LEN = 32;
exports.GCM_NONCE_LEN = 12;
exports.GCM_TAG_LEN = 16;
exports.XTS_TWEAK_LEN = 16;
exports.XTS_MIN_LEN = 16;
exports.MAC_LEN = 64;
exports.MASTER_LEN = 64;
exports.FORMAT_ID = "inf512-v1";
function header(alg) {
    return Uint8Array.from([...exports.MAGIC, exports.VERSION, alg, exports.KDF_HKDF_SHA512, 0]);
}
/** info = "inf512-v1|<product>|<purpose>|<id>" */
function infoString(product, purpose, id) {
    for (const p of [product, purpose, id]) {
        if (p.includes("|"))
            throw new Error("info components must not contain '|'");
    }
    return `${exports.FORMAT_ID}|${product}|${purpose}|${id}`;
}
class Inf5Error extends Error {
}
exports.Inf5Error = Inf5Error;
function parseHeader(b) {
    if (b.length < exports.HEADER_LEN)
        throw new Inf5Error("short envelope");
    for (let i = 0; i < 4; i++)
        if (b[i] !== exports.MAGIC[i])
            throw new Inf5Error("bad magic");
    if (b[4] !== exports.VERSION)
        throw new Inf5Error("unsupported version");
    if (b[6] !== exports.KDF_HKDF_SHA512 || b[7] !== 0)
        throw new Inf5Error("unsupported kdf/flags");
    if (b[5] !== exports.ALG_GCM && b[5] !== exports.ALG_XTS)
        throw new Inf5Error("unsupported alg");
    return { alg: b[5] };
}
