# @infinitum/mil

MIL edition contract. The nine hardware and wordmark editions, the four rules, public-exchange refusal, and the approval seal are specified in [docs/MIL.md](../../docs/MIL.md).

Software products in this repo also have a suffixed edition that stays off the public Data Exchange. The bare id remains the public product.

| Edition | Public product |
|---|---|
| `spectre-mil` | `spectre` (+SPCTR) |
| `eidetic-mil` | `eidetic` |
| `hrvst-mil` | `hrvst` |
| `cumulus-mil` | `cumulus` (Cumulus://Cloud) |
| `firmament-mil` | `firmament` |

`aether-mil` is already one of the nine editions. `offload("spectre-mil", …)` returns `{ delivered: false }` and does not call the collector. `offload("spectre", …)` still does.

A claim stays unpublished until `approveClaim`. `seal` throws before that.

```bash
pnpm --filter @infinitum/mil test
pnpm --filter @infinitum/mil typecheck
```
