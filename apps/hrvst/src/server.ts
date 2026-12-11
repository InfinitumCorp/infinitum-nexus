/**
 * HRVST service entry.
 *
 * Runs one window over a data directory. The owner and product come from the command line; nothing
 * is collected until the owner consents.
 *
 *   node --experimental-strip-types src/server.ts --owner cid:user --product veil [--data ./data] [--port 8789]
 *
 * Environment: `HRVST_DATA` (data directory), `HRVST_PORT`. The port needs a token in front of it
 * before it is exposed beyond localhost; see README.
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

if (!owner) {
  console.error("an owner is required: --owner cid:user");
  process.exit(2);
}

const service = new SurveillanceService({ owner, product, dataDir });
service.consent();
service.watch(dataDir ? `${dataDir}/vitals.json` : undefined);
const server = service.listen(port);
service.save();

server.on("listening", () => {
  console.log(`HRVST ${product} for ${owner} listening on http://127.0.0.1:${port}`);
  console.log(`sources: ${service.flowsReport().join(", ") || "none"}`);
});

const stop = async () => {
  server.close();
  await service.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
