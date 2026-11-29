import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { createCumulus } from "@infinitum/cumulus";
import { createMailApp, walletEnabled } from "./app.ts";

// MAIL_WALLET=off: the Russia copy, where FIRM and Firmament payments are not offered.
let base = "";
let server: ReturnType<ReturnType<typeof createMailApp>["server"]>;

before(async () => {
  const signer = generateSigner();
  const placeholder = "http://localhost:0";
  const suite = createCumulus({ ledger: new Ledger(undefined, { authorizedSigners: [signer.publicKey] }), signer, rpId: "localhost", origins: [placeholder], mailOrigin: placeholder });
  server = createMailApp({ suite, publicDir: join(import.meta.dirname, "..", "public"), origin: placeholder, secureCookies: false, billing: false, wallet: false, noTimers: true }).server();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

describe("MAIL_WALLET=off", () => {
  it("reads the switch from the environment; on unless set to off", () => {
    assert.equal(walletEnabled({}), true);
    assert.equal(walletEnabled({ MAIL_WALLET: "on" }), true);
    for (const off of ["off", "OFF", "false", "0", "no", " off "]) assert.equal(walletEnabled({ MAIL_WALLET: off }), false, off);
  });

  it("has no wallet routes", async () => {
    for (const [method, path] of [["GET", "/api/wallet"], ["POST", "/api/wallet/pay"]]) {
      const res = await fetch(base + path, { method, headers: { "content-type": "application/json", "x-cumulus": "1" }, body: method === "POST" ? "{}" : undefined });
      assert.equal(res.status, 404, path);
      await res.arrayBuffer();
    }
  });

  it("the rest of Mail still answers", async () => {
    const res = await fetch(`${base}/api/auth/issuer`);
    assert.equal(res.status, 200);
    await res.arrayBuffer();
  });
});
