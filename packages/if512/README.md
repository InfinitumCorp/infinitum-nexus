# `@infinitum/if512`

Encryption at rest for every Infinitum product: 512 bits of key material, SHA-512
derivation, two independent AES-256-GCM layers.

Node has no `aes-512-gcm`, so a 512-bit secret is split into two 256-bit keys and the
payload is encrypted under one and then the other, with a real 128-bit tag on each;
opening runs in reverse so an outer forgery never reaches the inner key. `docs/ENCRYPTION.md`
in the repository root has the design, the rules and what it does not claim.

```ts
import { openText, randomSecret, sealText, subkey } from "@infinitum/if512";

const secret = randomSecret();                    // 64 bytes
const key = subkey(secret, `record:${id}`);       // 64 bytes, namespaced per record
const sealed = sealText("private note", key);     // base64, starts with IF512
openText(sealed, key);                            // "private note"
```

- `sealBytes` / `openBytes` are the byte-level pair; they take the two keys explicitly and
  an optional AAD bound into both tags.
- `sealWithPassword` / `openWithPassword` run scrypt at cost 2^15 per layer for passwords.
- Version 1 payloads (single layer, 32-byte key) still open, so old records keep working.
- Never log key material. New writes are always the current version.

A wrong-length key still seals (it is hashed to 512 bits) and fails on open, so a
misconfiguration shows up on read rather than blocking a save.
