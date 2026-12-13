/**
 * HTTP API for the Data Exchange.
 * Run with: node --experimental-strip-types src/server.ts
 *
 * DATA_DIR (default ./data) holds exchange.json and firmament.jsonl.
 * HOST (default 127.0.0.1) and PORT (default 8787) set the listen address.
 * DATA_EXCHANGE_API_TOKEN is the bearer token for every route except
 * GET /health and GET /datasets; without it those routes answer 503.
 *
 * POST /datasets
 * GET  /datasets
 * POST /sell                 { datasetId, buyerId, amountUsd, licenseeAddress? }
 * GET  /sales
 * GET  /cdat
 * GET  /cdat/:tokenId        token, mint intent, and CdatLicense.mint calldata
 * GET  /payouts/:cid
 * POST /payouts/:saleId/settle
 */
import { createServer } from "node:http";
import { join } from "node:path";
import { DataExchange } from "@infinitum/data-exchange";
import { FileStore, Ledger, generateSigner } from "@infinitum/firmament";

import { loadGeoRouting } from "./geo-config.ts";
import { createHandler } from "./http.ts";

const dataDir = process.env.DATA_DIR ?? join(import.meta.dirname, "..", "data");
loadGeoRouting(dataDir);
const ledger = new Ledger(new FileStore(join(dataDir, "firmament.jsonl")));
const signer = generateSigner();
ledger.authorize(signer.publicKey);

const dx = new DataExchange(ledger, signer, join(dataDir, "exchange.json"));

await dx.load();
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const apiToken = process.env.DATA_EXCHANGE_API_TOKEN;
if (!apiToken?.trim()) console.warn("DATA_EXCHANGE_API_TOKEN is not set: only GET /health and GET /datasets are served");
createServer(createHandler({ dx, apiToken })).listen(port, host, () => {
  console.log(`Data Exchange API listening on http://${host}:${port}`);
});
