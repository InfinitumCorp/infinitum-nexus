/**
 * Architect server: serves the web app and /api/perform.
 * Records evidence on Firmament.
 */
import { createServer } from "node:http";
import { Ledger, MemoryStore } from "@infinitum/firmament";
import { allowedAutonomyFromEnv, createHandler, performLimitFromEnv } from "./http.ts";
import { registerDefaultInstruments } from "./instruments.ts";
import { config, log } from "./config.ts";
import { loadGeoRouting } from "./geo-config.ts";

loadGeoRouting(process.env.DATA_DIR ?? "data");

const { port: PORT } = config;

registerDefaultInstruments();

const server = createServer(createHandler({
  ledger: new Ledger(new MemoryStore()),
  allowedAutonomy: allowedAutonomyFromEnv(process.env.ARCHITECT_ALLOWED_AUTONOMY),
  labyrinthEndpoint: process.env.LBRNTH_ENDPOINT,
  performLimit: performLimitFromEnv(process.env.ARCHITECT_RATE_LIMIT),
}));

server.listen(PORT, () => {
  log("info", `:\\ARCHITECT\\ listening on http://localhost:${PORT}`);
});
