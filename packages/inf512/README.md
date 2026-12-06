# `@infinitum/inf512`

Re-export of the **frozen inf512-v1 envelope** for the nexus monorepo: an
`INF5 | version=1 | alg | kdf=1 | flags=0` header, then alg 1 = AES-256-GCM
(salt 32, nonce 12, tag 16) or alg 2 = AES-256-XTS + HMAC-SHA-512 (salt 32,
tweak 16, mac 64), with subkeys from HKDF-SHA-512 over a 64-byte master key.

The implementation is vendored byte-identical in `third_party/inf512-v1/`
(upstream commit and rules: `third_party/UPSTREAM.md`). Nothing here edits those
bytes; this wrapper just makes them importable as a workspace package.

```ts
import { format, node, web } from "@infinitum/inf512";

const master = node.randomMaster(); // 64 bytes — store in the keystore/env, never in git
const info = format.infoString("myapp", "records", "row-42"); // bind the record id
const sealed = node.sealGcm(master, info, new TextEncoder().encode("hi"));
node.openGcm(master, info, sealed);
```

For files/volumes on Node there is also `sealXts` / `openXts`
(16-byte tweak from `tweakFromSector(sector)`); in a browser or Worker use the
GCM path from `web` only — WebCrypto has no XTS, and none is faked here.

Day-to-day sealing inside nexus normally goes through `@infinitum/if512`
(`packages/if512`, two-layer cascade). Use this package when cross-language
envelope compatibility with the other Infinitum products matters.
