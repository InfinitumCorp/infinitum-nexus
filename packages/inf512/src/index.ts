/**
 * Re-export of the frozen inf512-v1 reference envelope.
 *
 * The bytes live in `third_party/inf512-v1/`, byte-identical to upstream
 * `InfinitumCorp/infinitum-crypto` (commit and rules in `third_party/UPSTREAM.md`).
 * TypeScript sources are kept verbatim; the runtime imports upstream's own `tsc`
 * build from `dist/src/`, because this repo executes TypeScript with
 * `--experimental-strip-types`, which does not resolve a `.js` specifier to a `.ts`
 * file. Do not edit either side — the vectors are the contract.
 *
 * The frozen envelope is `INF5 | version=1 | alg | kdf=1 | flags=0 | salt(32) |
 * nonce(12)/tweak(16) | ciphertext | tag(16)/mac(64)` with alg 1 = AES-256-GCM and
 * alg 2 = AES-256-XTS + HMAC-SHA-512, subkeys from HKDF-SHA-512.
 */
import * as format from "../../../third_party/inf512-v1/dist/src/format.js";
import * as node from "../../../third_party/inf512-v1/dist/src/node.js";
import type * as webType from "../../../third_party/inf512-v1/dist/src/web.js";

export { format, node };
export const web: Promise<typeof webType> = import("../../../third_party/inf512-v1/dist/src/web.js") as Promise<typeof webType>;
