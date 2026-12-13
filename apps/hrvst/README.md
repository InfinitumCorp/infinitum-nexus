# [HRVST]™ service

The running half of HRVST. Product apps capture through the core package; this service is what holds
the result: consent, the Personal Silo, the gateway push, the live ticker and the collector API.

```sh
node --experimental-strip-types src/server.ts --owner cid:user --product veil --data ./data --port 8789
```

| Flag | Environment | Meaning |
|---|---|---|
| `--owner` | `HRVST_OWNER` | The Cumulus ID whose data this window holds (required) |
| `--product` | `HRVST_PRODUCT` | The product id (default `veil`, must exist in the registry) |
| `--data` | `HRVST_DATA` | Data directory: state file, silo secret, vitals file |
| `--port` | `HRVST_PORT` | Collector API port (default `8789`) |
| – | `HRVST_HOST` | Address to bind (default `127.0.0.1`) |
| – | `HRVST_TOKEN` | Bearer token for the collector API (environment only) |

## What it does on start

1. Builds a service for the owner and product, loads nothing, and grants HRVST for the product's
   own sources (the owner can still narrow or withdraw that).
2. Opens the window: the ticker starts and reads the vitals file the browser writes.
3. Serves the collector API.

## API

Every capture lands in the Personal Silo before it is reported.

| Method | Path | Body | Result |
|---|---|---|---|
| `GET` | `/healthz` | – | window stats |
| `POST` | `/v1/consent` | `{ product?, scopes? }` | the grant |
| `POST` | `/v1/push` | `{ packets: [] }` | accepted and rejected ids |
| `POST` | `/v1/watcher` | – | a short-lived watcher credential |
| `POST` | `/v1/coin` | `{ id }` | a capture receipt code |

Every `POST` needs `Authorization: Bearer <key>`: either `HRVST_TOKEN` or a key the process minted
with `guard_for`. With no token configured and no valid key the answer is `503`. `/healthz` is open.
Pushed packets must belong to the window's owner. Bodies are capped at 64 KiB (`/v1/push`: 8 MiB,
1000 packets). The service speaks plain HTTP: keep it on loopback or put TLS in front of it.

## Data layout

```
data/
  hrvst-state.json   consent, accounts, silo index, plan, permitted sources
  silo.key           64-byte silo secret (created on first start, mode 600)
  vitals.json        written by the browser side; read by the ticker
```

The silo secret is what makes kept payloads readable. Lose it and kept packets no longer open;
back it up with the state file.
