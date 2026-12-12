# Vendored: infinitum-crypto (inf512-v1 reference implementation)

- Upstream repo: `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
- Upstream commit at vendoring time: `6d7b7751354059ee594cf3635e9cdf07780da371`
  ("Add README and SECURITY-ENCRYPTION.md")
- Vendored on: 2026-12-06

## What is here

| Path | Origin |
|---|---|
| `inf512-v1/src/*.ts` | Verbatim copy of upstream `src/` — the frozen envelope contract. Byte-identical (`diff -r` verified); do not edit. |
| `inf512-v1/vectors/inf512-v1.json` | Verbatim cross-language known-answer vectors. The contract for every platform test; envelope bytes are frozen. |
| `inf512-v1/dist/src/*` | Upstream's own `tsc` build output of those sources. This repo runs TypeScript with `node --experimental-strip-types`, which does not resolve a `.js` specifier to a `.ts` file, so packages that exercise the frozen-envelope path import from `dist/`. Committed despite the repo-wide `dist` ignore. Regenerate with `pnpm --filter @infinitum/inf512 build:vendor` if upstream ever changes; a test fails if it drifts. |
| `inf512-v1/README.md`, `inf512-v1/SECURITY-ENCRYPTION.md` | Verbatim upstream docs. |

## Rules

- Keep `src/` byte-identical so the vectors stay meaningful (`diff -r` against upstream before committing).
- Envelope bytes are FROZEN. Never change header layout, alg/kdf codes, or the vector files.
- Runtime entry point here: `third_party/inf512-v1/dist/src/index.js` (Node path),
  `third_party/inf512-v1/dist/src/web.js` (WebCrypto parity tests).
- This monorepo's day-to-day sealing goes through the house package
  `packages/if512` (`@infinitum/if512`, two-layer AES-256-GCM cascade). The vendored
  reference adds the frozen INF5 envelope and its vectors; both are described in the
  repository root `SECURITY-ENCRYPTION.md`.
