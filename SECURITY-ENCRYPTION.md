# Security: encryption at rest in infinitum-nexus (inf512-v1)

**There is no "AES-512".** inf512-v1 means *512-bit key material*: a 64-byte
(512-bit) master key, AES-256 in two independent layers, and SHA-512-based
derivation throughout. This monorepo is the code behind **Cumulus://ID** and the
shared foundation for the Infinitum products; it encrypts everything it persists
as customer content.

## The two cryptographic pieces

| Piece | Where | What it is |
|---|---|---|
| House package | `packages/if512` (`@infinitum/if512`) | 512-bit material split into two independent 256-bit AES-256-GCM layer keys (SHA-512 derivation, scrypt for passwords, legacy v1 reader). Design and rules: `docs/ENCRYPTION.md`. |
| Frozen envelope reference | `third_party/inf512-v1/` re-exported by `packages/inf512` (`@infinitum/inf512`) | Vendored byte-identical from `InfinitumCorp/infinitum-crypto` (commit in `third_party/UPSTREAM.md`). Frozen `INF5` envelope: alg 1 = AES-256-GCM, alg 2 = AES-256-XTS + HMAC-SHA-512, subkeys via HKDF-SHA-512. Tests reproduce `vectors/inf512-v1.json`. |

Products do not hand-roll ciphers; they import one of these two. New code should
prefer `@infinitum/if512` for record/message/token sealing and consult the frozen
reference when cross-language envelope compatibility matters. In a browser or
Worker only GCM is available — XTS is not faked there (`apps/firm-wallet` derives
its 512-bit material with WebCrypto PBKDF2 over SHA-512).

## Where it is applied

| Surface | Package | Keys |
|---|---|---|
| CID TOTP secrets | `packages/cid` | 512-bit master (or legacy 32-byte), owner bound as AAD |
| Cloud Drive records, DEK wrap, file chunks | `packages/cloud` | 512-bit master + per-file DEK, chunk nonce from file salt + index |
| Mail envelopes and key wrapping | `packages/mail` | 512-bit content key, HKDF-SHA-512 wrapping |
| FABRIC messages | `packages/fabric` | 64-byte keys through `aead.ts` |
| E(O)N frames | `packages/eon` | 64-byte directional keys |
| HRVST silo, outbox and drops | `packages/hrvst` | 512-bit store secret per owner |
| Labyrinth organizations | `packages/lbrnth` | 64-byte per-organization key |
| Cumulus rows | `packages/cumulus` | 512-bit master, per-row derivation bound to row id |
| SCALVS vault memory | `packages/scalus` | 512-bit vault secret, per entry |

Each consumer keeps a reader for data written before its change (v1 layouts,
plaintext), so stored records still open and are rewritten at the new width on
their next save. `docs/ENCRYPTION.md` documents the per-version layouts.

## Master keys

- 64 random bytes per user/org/device (`randomSecret()` / `randomMaster()`).
  One per deployment. **Never committed** — they arrive from environment/config:
  `CID_SECRET_KEY`, `CUMULUS_CLOUD_KMS_KEY_NAME` (naming the env var that holds
  the bytes), FIRMAMENT_SIGNER_KEY-derived HKDF, per-package equivalents.
- A 32-byte legacy key still reads everywhere and older writers still accept it;
  new writes use 64 bytes wherever the surface supports it.
- Context (record id, account CID, chunk index) is bound into derivation or AAD
  so a sealed value cannot be moved to another record.
- Rotation: pin the old key's derived values before rotating a parent key (see
  `deriveCidSecretKey` in `packages/cid/src/secret-box.ts`); readers accept prior
  versions so records migrate on their next write.

## Verification

`pnpm --filter @infinitum/if512 test && pnpm --filter @infinitum/inf512 test`
runs the low-level suites. Every consuming package carries `.enc.test.ts`
(round-trip through the real call path, tamper, wrong key/context). The vendored
reference reproduces the frozen cross-language vectors (SHA-512/HKDF/HMAC,
GCM, XTS raw and envelope, Argon2id RFC 9106, IEEE 1619 XTS-AES-256), tamper,
wrong-key/wrong-info, migration, and Node ↔ WebCrypto parity.

## Honest scope — what is NOT covered

- Transport/TLS and traffic between services; keys in a compromised running
  process; data before encryption or after decryption.
- Searchable fields: anything queried in SQL stays plaintext by design (row
  payload JSON is sealed; the columns above it stay queryable).
- Third-party internals: secrets that live inside vendored dependencies' own
  storage are out of scope.
- Metadata: sizes, info strings, and timing are observable.
- XTS alone gives confidentiality without authentication; where the reference's
  XTS path is used, the HMAC-SHA-512 layer covers each envelope, but per-envelope
  MAC does not stop wholesale rollback/reordering — bind sector/ID into `info`.
- Random 96-bit GCM nonces are safe for ~2^32 messages per subkey; fresh salts
  give each envelope its own subkey.
- Not FIPS validated. Browser surfaces mirror, but cannot import, the Node
  package; their parity is covered by tests on the Node side and must be kept in
  step when porting (`docs/ENCRYPTION.md`).
