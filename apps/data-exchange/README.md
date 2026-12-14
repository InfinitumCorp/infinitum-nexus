# Data Exchange API

Minimal HTTP server for the Cumulus Data Exchange.

```sh
cd apps/data-exchange
node --experimental-strip-types src/server.ts
```

It listens on `127.0.0.1:8787`; set `HOST` and `PORT` to change that.

## Access

`GET /health` and `GET /datasets` (the public catalogue) are open. Every other route needs
`Authorization: Bearer $DATA_EXCHANGE_API_TOKEN`. If the variable is unset those routes answer 503.
Use a long random value, keep it out of the repo, and put TLS in front before serving anything
beyond loopback. The token is a single operator key: it does not identify individual owners or buyers.

Request bodies are limited to 64 KiB. Sale amounts are rounded to whole cents; an amount that rounds
to zero, or is too large to count exactly in cents, is refused with 400.

## Endpoints

- `GET /health` — liveness
- `POST /datasets` — package and list a dataset (needs an existing data-licensing consent)
- `GET /datasets` — listed datasets
- `POST /sell` — `{ "datasetId": "...", "buyerId": "...", "amountUsd": 100 }`, optional `licenseeAddress`
- `GET /sales`
- `GET /cdat`, `GET /cdat/:tokenId`
- `GET /payouts/:cid`
- `POST /payouts/:saleId/settle`

Consent grants are recorded on the Firmament ledger in `DATA_DIR/firmament.jsonl`.
