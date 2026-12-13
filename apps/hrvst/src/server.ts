/**
 * HRVST service entry.
 *
 * Runs one window over a data directory. The owner and product come from the command line; nothing
 * is collected until the owner consents.
 *
 *   node --experimental-strip-types src/server.ts --owner cid:user --product veil [--data ./data] [--port 8789]
 *
 * Environment: `HRVST_DATA` (data directory), `HRVST_PORT`, `HRVST_HOST` (default 127.0.0.1) and
 * `HRVST_TOKEN` (bearer token for the collector API; its write routes answer 503 without it).
 */
import { SurveillanceService } from "@infinitum/hrvst";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const owner = arg("owner") ?? process.env.HRVST_OWNER;
const product = arg("product") ?? process.env.HRVST_PRODUCT ?? "veil";
const dataDir = arg("data") ?? process.env.HRVST_DATA;
const port = Number(arg("port") ?? process.env.HRVST_PORT ?? 8789);
const host = process.env.HRVST_HOST || "127.0.0.1";
const token = process.env.HRVST_TOKEN?.trim() || undefined;

if (!owner) {
  console.error("an owner is required: --owner cid:user");
  process.exit(2);
}

const service = new SurveillanceService({ owner, product, dataDir, token });
service.consent();
service.watch(dataDir ? `${dataDir}/vitals.json` : undefined);
const server = service.listen(port, host);
service.save();

server.on("listening", () => {
  console.log(`HRVST ${product} for ${owner} listening on http://${host}:${port}`);
  if (!token) console.log("HRVST_TOKEN is not set: the collector API write routes are off");
  console.log(`sources: ${service.flowsReport().join(", ") || "none"}`);
});

const stop = async () => {
  server.close();
  await service.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
