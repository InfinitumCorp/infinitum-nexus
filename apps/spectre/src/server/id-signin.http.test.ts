/**
 * The page a signed-out person sees after tapping "Sign in with Cumulus ID" in a product:
 * Cumulus://ID's own page, not the +SPCTR CRM.
 */
import { generateKeyPairSync, createHash, randomBytes } from "node:crypto";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { CidService, signerFromJwk } from "@infinitum/cid";
import { SpectreCRM } from "../core/crm.ts";
import { createApp } from "./app.ts";
import { idSigninNext, staticPathFor, wantsIdSignin } from "./id-signin.ts";

const here = dirname(fileURLToPath(import.meta.url));
const AUTH = "/realms/cumulus/protocol/openid-connect/auth";

describe("idSigninNext", () => {
  it("accepts only same-origin paths under the OpenID Connect endpoints", () => {
    assert.equal(idSigninNext(`${AUTH}?client_id=scalvs&state=a`), `${AUTH}?client_id=scalvs&state=a`);
    assert.equal(idSigninNext(`https://id.cumuluscloud.app${AUTH}?x=1`), `${AUTH}?x=1`);
    // The native apps (SCALVS, VEIL, Architect, ...) sign in through the product authorize endpoint.
    assert.equal(idSigninNext("/api/id/authorize?client_id=scalvs&state=a"), "/api/id/authorize?client_id=scalvs&state=a");
    for (const bad of [
      "https://evil.example/realms/cumulus/protocol/openid-connect/auth",
      "//evil.example/realms/cumulus/protocol/openid-connect/auth",
      "/\evil.example",
      "/api/id/authorize/../x",
      "/api/id/authorizex",
      "/#/today",
      "/realms/cumulus/protocol/openid-connect/../../../x",
      "javascript:alert(1)",
      "",
      null,
      undefined,
    ]) assert.equal(idSigninNext(bad as string), null, String(bad));
  });

  it("only takes over the home page", () => {
    assert.equal(wantsIdSignin(new URL(`https://id.cumuluscloud.app/?next=${encodeURIComponent(AUTH)}`)), true);
    assert.equal(wantsIdSignin(new URL("https://id.cumuluscloud.app/")), false);
    assert.equal(wantsIdSignin(new URL(`https://id.cumuluscloud.app/x?next=${encodeURIComponent(AUTH)}`)), false);
  });
});

describe("Cumulus://ID sign-in page on the ID host", () => {
  let server: Server;
  let base: string;
  const publicDir = join(here, "../../public");

  before(async () => {
    const signer = generateSigner();
    const ledger = new Ledger(undefined, { authorizedSigners: [signer.publicKey] });
    const cid = new CidService({ ledger, signer, rpId: "id.cumuluscloud.app", origins: ["https://id.cumuluscloud.app"] });
    const crm = new SpectreCRM({ ledger, signer });
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const oidcSigner = signerFromJwk({ ...privateKey.export({ format: "jwk" }), kid: "t" });
    const app = createApp({ cid, crm, ai: {}, publicDir, secureCookies: true, origin: "https://id.cumuluscloud.app", oidcSigner });
    server = app.server();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));

  const get = (path: string) => fetch(base + path, { redirect: "manual" });

  it("the authorize redirect for a product lands on the Cumulus://ID page", async () => {
    const challenge = createHash("sha256").update(randomBytes(32)).digest("base64url");
    const q = new URLSearchParams({
      client_id: "scalvs", redirect_uri: "https://scalvs.app/signed-in", response_type: "code",
      scope: "openid", code_challenge: challenge, code_challenge_method: "S256", state: "s",
    });
    const auth = await get(`${AUTH}?${q}`);
    assert.equal(auth.status, 302);
    const loc = auth.headers.get("location")!;
    const url = new URL(loc, "https://id.cumuluscloud.app");
    assert.equal(url.searchParams.get("next"), `${AUTH}?${q}`);
    assert.ok(url.searchParams.get("for"));
    const page = await get(loc);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /<title>Cumulus:\/\/ID<\/title>/);
    assert.doesNotMatch(html, /SPCTR/);
    assert.match(html, /Sign in with Cumulus ID/);
    assert.match(html, /Create a Cumulus ID/);
    assert.match(html, /src="\/signin\.js"/);
  });

  it("serves the page for a valid next, and Spectre's own page otherwise", async () => {
    const withNext = await (await get(`/?next=${encodeURIComponent(AUTH + "?client_id=scalvs")}&for=SCALVS.ai`)).text();
    assert.match(withNext, /<title>Cumulus:\/\/ID<\/title>/);
    const plain = await (await get("/")).text();
    assert.match(plain, /<title>\+SPCTR™<\/title>/);
  });

  it("does not treat an off-site or out-of-scope next as a sign-in", async () => {
    for (const next of ["https://evil.example/realms/cumulus/protocol/openid-connect/auth", "//evil.example/x", "/api/auth/logout", "/realms/cumulus/protocol/openid-connect/../x"]) {
      const html = await (await get(`/?next=${encodeURIComponent(next)}`)).text();
      assert.match(html, /<title>\+SPCTR™<\/title>/, next);
    }
  });

  it("the page script continues to next, validates it, and uses the providers endpoint", () => {
    const js = readFileSync(join(publicDir, "signin.js"), "utf8");
    assert.match(js, /\/realms\/cumulus\/protocol\/openid-connect\//);
    assert.match(js, /location\.assign\(next\)/);
    assert.match(js, /\/api\/auth\/providers/);
    assert.match(js, /oauth\/\$\{encodeURIComponent\(p\.id\)\}\/start\$\{q\}/);
    assert.doesNotMatch(js, /google|apple|github/i);
  });

  it("the Worker picks the same page for a product sign-in", () => {
    assert.equal(staticPathFor(new URL(`https://id.cumuluscloud.app/?next=${encodeURIComponent(AUTH)}&for=SCALVS.ai`)), "/signin.html");
    assert.equal(staticPathFor(new URL(`https://ru.id.cumuluscloud.app/?next=${encodeURIComponent(AUTH)}`)), "/signin.html");
    assert.equal(staticPathFor(new URL("https://id.cumuluscloud.app/")), "/index.html");
    assert.equal(staticPathFor(new URL("https://id.cumuluscloud.app/?next=https%3A%2F%2Fevil.example%2Fx")), "/index.html");
    assert.equal(staticPathFor(new URL("https://id.cumuluscloud.app/app.js")), "/app.js");
  });
});
