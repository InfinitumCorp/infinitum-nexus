import { labyrinthFromEnvironment } from "@infinitum/lbrnth";
/**
 * Cumulus://Mail.
 * Run: node --experimental-strip-types src/server.ts
 *
 *   PORT             default 3010
 *   MAIL_ORIGIN      public origin (passkeys are bound to it), default http://localhost:PORT
 *                    Production is https://mail.cumuluscloud.app (CUMULUS_MAIL_ORIGIN).
 *   MAIL_DATA_DIR    default ./data
 *   OMNIROUTE_API_KEY turns on SCALVS briefs and Clean suggestions on open-weight models
 *                    (backup hosts: packages/ai/src/env.ts)
 *   CUMULUS_MAIL_MASTER_KEY  base64 32-byte Cumulus Tunnel master key (otherwise data/tunnel-master.key)
 *   Social sign-in variables, as in +SPCTR (GOOGLE_CLIENT_ID, ...). Callback:
 *   {MAIL_ORIGIN}/api/auth/oauth/{provider}/callback
 *   MAIL_BILLING=off  no billing routes and no calls to the revenue API (Stripe doesn't serve Russia)
 *   MAIL_WALLET=off   no FIRM Wallet and no payments attached to mail (Russia)
 *
 * Outside mail without Cloudflare (README, "Node mode with Postfix"):
 *   MAIL_INBOUND_PORT, MAIL_INBOUND_TOKEN(_FILE), MAIL_INBOUND_AUTHSERV_ID  Postfix -> Mail (node-mail.ts)
 *   MAIL_SMTP_HOST, MAIL_SMTP_PORT, MAIL_SMTP_USER, MAIL_SMTP_PASSWORD     Mail -> relay (smtp.ts)
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { Ledger, FileStore, generateSigner, signerFromPrivateKey } from "@infinitum/firmament";
import { cookieDomainForHost, readCumulusDomain, socialFromEnv, upstreamIssuerFromEnv } from "@infinitum/cid";
import { createCumulus, emptyCumulusStores, loadCumulusStores, loadOrCreateMasterKey, loadSnapshot, saveCumulusStores, saveSnapshot } from "@infinitum/cumulus";
import { billingEnabled, createMailApp, walletEnabled } from "./app.ts";
import { inboundConfigFromEnv, startInboundListener, startOutboundLoop } from "./node-mail.ts";
import { deliverOutbound } from "./outbound.ts";
import { smtpConfigFromEnv, smtpSender } from "./smtp.ts";
import { diskFileStore } from "./files.ts";
import { WorkspaceStore } from "./workspace.ts";

import { loadGeoRouting } from "./geo-config.ts";

const port = Number(process.env.PORT ?? 3010);
loadGeoRouting(process.env.MAIL_DATA_DIR ?? join(import.meta.dirname, "..", "data"));
const cumulus = readCumulusDomain();
const origin = (process.env.MAIL_ORIGIN ?? `http://localhost:${port}`).replace(/\/$/, "");
const dataDir = process.env.MAIL_DATA_DIR ?? join(import.meta.dirname, "..", "data");
mkdirSync(dataDir, { recursive: true });

const keyFile = join(dataDir, "firmament-signer.key");
let signer;
if (existsSync(keyFile)) signer = signerFromPrivateKey(readFileSync(keyFile, "utf8").trim());
else {
  signer = generateSigner();
  writeFileSync(keyFile, signer.exportPrivateKey());
  chmodSync(keyFile, 0o600);
}
const ledger = new Ledger(new FileStore(join(dataDir, "firmament.jsonl")), { authorizedSigners: [signer.publicKey] });
const verified = await ledger.verify();
if (!verified.ok) {
  console.error(`Firmament ledger failed verification at entry ${verified.brokenAt}: ${verified.reason}. Refusing to start.`);
  process.exit(1);
}

const stores = loadCumulusStores(dataDir, emptyCumulusStores());
const social = socialFromEnv();
const masterKey = loadOrCreateMasterKey(dataDir);
const suite = createCumulus({ labyrinth: labyrinthFromEnvironment(process.env, process.env.LBRNTH_SNAPSHOT_FILE ?? join(dataDir, "labyrinth.json")), ledger, signer, rpId: new URL(origin).hostname, origins: [origin], stores, social: { providers: social }, mailOrigin: origin, masterKey, upstreamIssuer: upstreamIssuerFromEnv(process.env) });
const backfilled = await suite.provisionAll();

// Cumulus://Drive here: its metadata in workspace.json, file contents (and mail attachments) under files/.
const workspacePath = join(dataDir, "workspace.json");
const workspaceStore = existsSync(workspacePath) ? loadSnapshot(workspacePath, new WorkspaceStore()) : new WorkspaceStore();
const save = () => {
  saveCumulusStores(dataDir, stores, { tunnel: suite.tunnel });
  saveSnapshot(workspacePath, workspaceStore);
};

const files = diskFileStore(join(dataDir, "files"));
const billing = billingEnabled();
const app = createMailApp({
  suite,
  files,
  billing,
  wallet: walletEnabled(),
  workspaceStore,
  publicDir: join(import.meta.dirname, "..", "public"),
  origin,
  secureCookies: origin.startsWith("https://"),
  cookieDomain: cookieDomainForHost(new URL(origin).hostname, cumulus.cookieDomain),
  onChange: save,
});
if (backfilled) save();

app.server().listen(port, () => {
  console.log(`Cumulus://Mail listening on ${origin} (ledger: ${verified.length} verified entries, mailboxes: ${stores.mail.mailboxes.size})`);
});

// Outside mail. Each step runs to completion and is saved before the next one starts.
const saved = async <T>(fn: () => Promise<T>): Promise<T> => {
  const result = await fn();
  save();
  return result;
};
const inbound = inboundConfigFromEnv();
if (inbound) {
  startInboundListener(inbound, { files, receive: (mail) => saved(() => suite.mail.receive(mail)) });
  console.log(`Inbound mail from Postfix on 127.0.0.1:${inbound.port} (trusting Authentication-Results from ${inbound.authservId})`);
}
const smtp = smtpConfigFromEnv();
if (smtp) {
  startOutboundLoop(() => deliverOutbound(saved, suite.mail, smtpSender(smtp, files)));
  console.log(`Outside mail goes out through ${smtp.host}:${smtp.port}${smtp.user ? ` as ${smtp.user}` : ""}`);
} else {
  console.log("MAIL_SMTP_HOST isn't set: mail to outside addresses stays queued.");
}
if (!billing) console.log("Billing is off (MAIL_BILLING=off).");
