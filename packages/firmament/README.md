# @infinitum/firmament

Firmament Network core: an append-only, hash-chained, Ed25519-signed ledger. The public domain is `FIRMAMENT_ROOT_DOMAIN`, default `firmnetwork.app`.

A payload with `classification: "mil"` remains on the local ledger. `preparePublicAnchor` leaves that record's hash out of the Merkle root prepared for a public Base anchor. `prepareAnchor` itself is unchanged and still hashes whatever list it is given.

```bash
pnpm --filter @infinitum/firmament test
pnpm --filter @infinitum/firmament typecheck
```
