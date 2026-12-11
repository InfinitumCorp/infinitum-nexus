# Encryption at rest

Every Infinitum product that stores customer content encrypts it with **512 bits of
key material**. One shared package does the work: `packages/if512`. Products do not
hand-roll ciphers.

## Why not literally `aes-512`

Node has no 512-bit AES: OpenSSL exposes AES at most at 256 bits. `if512` therefore
uses AES-256-GCM in **two independent layers**, and derives 64 bytes of material with
**SHA-512**, so a 512-bit secret is used end to end:

- 512-bit secret (64 bytes) → SHA-512 derivation, or scrypt at cost 2^15 for passwords → split into k1 and k2
- encrypt the inner layer under k2, then the outer layer under k1, with a real 128-bit tag on each
- decrypt in reverse: an outer forgery never reaches the inner key

While k1 and k2 are independent the cascade is at least as strong as the stronger
layer; the point of the pairing is that a forged or leaked single key is not enough.

## Layout

Base64, always starting with the magic `IF512`, so a wrong format fails loudly
instead of decrypting to nonsense.

| Version | Bytes | Use |
| --- | --- | --- |
| 2 | magic, ver, salt16, iv1 12, tag1 16, tag2 16, ct | secrets (raw key material) |
| 3 | same, but the salt feeds scrypt and the iv follows a distinct version byte | passwords |
| 1 | magic, ver, salt8, iv12, tag16, ct | legacy, read only |

`iv2` is `iv1` with the top bit flipped: two independent nonces without storing a
second random draw.

## Rules

- Never log key material, and never send it with the ciphertext.
- Passwords go through `sealWithPassword` (scrypt 2^15 per layer), never a bare hash.
- Bind context (record id, channel, message) as AAD where the ciphertext is addressed,
  so a sealed value cannot be moved to another record.
- New writes are always the latest version. Readers keep the legacy branch until the
  stored data has been rewritten.
- Browser code (WebCrypto, e.g. `apps/firm-wallet`) mirrors this design; it cannot
  import the Node package, so keep the layout identical when porting.

## Where it is applied

| Surface | Package | Keys |
| --- | --- | --- |
| CID TOTP secrets | `packages/cid` | 512-bit master, owner bound in |
| Cloud Drive records and chunks | `packages/cloud` | 512-bit record key and per-file DEK |
| Mail envelopes and key wrapping | `packages/mail` | 512-bit content key, HKDF-SHA512 wrapping |
| FABRIC messages | `packages/fabric` | `randomKey()` is 64 bytes |
| E(O)N frames | `packages/eon` | 64-byte directional keys |
| HRVST silo, outbox and drops | `packages/hrvst` | 512-bit store secret per owner |
| Labyrinth organizations | `packages/lbrnth` | 64-byte per-organization key from a 64-byte `LBRNTH_MASTER_KEY` (a legacy 32-byte master still runs at 256 bits; rotate with `apps/lbrnth-host/src/move-cli.ts`) |
| Cumulus rows | `packages/cumulus` | 512-bit master, per-row derivation |
| SCALVS vault memory | `packages/scalus` | 512-bit vault secret, per entry |
| FIRM Wallet recovery phrase | `apps/firm-wallet` | PBKDF2-SHA512 512-bit material (WebCrypto) |

Every one of these keeps a reader for data written before the change, so stored
records still open and are rewritten at the new width on their next save.

## Not claimed

Encryption at rest does not defend against a compromised runtime: someone who can run
code in the process can read the keys. It protects stored data, backups and leaked
stores. A weak key still seals (it is hashed to 512 bits) and only fails when read,
so a misconfiguration surfaces on load rather than blocking a save.
