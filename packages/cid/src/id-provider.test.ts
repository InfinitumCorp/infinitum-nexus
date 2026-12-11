import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { idClientFor } from "./id-clients.ts";
import { loadOidcSigner, signerFromJwk, verifyOidcToken } from "./oidc-sign.ts";
import { safeProductReturn } from "./product-idp.ts";

describe("shared product clients", () => {
  it("accepts each product origin and rejects a lookalike", () => {
    assert.ok(idClientFor("cumulus-cloud", "https://drive.cumuluscloud.app/files"));
    assert.ok(idClientFor("cumulus-cloud", "https://mail.cumuluscloud.app/"));
    assert.ok(idClientFor("cumulus-mail", "https://mail.cumuluscloud.app/inbox"));
    assert.ok(idClientFor("scalvs", "https://ru.scalvs.app/account"));
    assert.ok(idClientFor("cndctr", "https://cndctr.app/api/auth/callback"));
    assert.ok(idClientFor("fabric", "https://infinitumfabric.app/api/auth/callback"));
    assert.ok(idClientFor("fabric", "https://ru.infinitumfabric.app/_synapse/client/oidc/callback"));
    assert.ok(idClientFor("defense", "https://infinitumdefense.com/"));
    assert.ok(idClientFor("hrvst", "https://ru-hrvst.infinitumcorporation.ai/"));
    assert.equal(idClientFor("hrvst", "http://ru-hrvst.infinitumcorporation.ai/"), null);
    assert.ok(idClientFor("zerkalo", "https://ru-zerkalo.infinitumcorporation.ai/"));
    assert.equal(idClientFor("zerkalo", "https://ru-zerkalo.infinitumcorporation.ai.evil.example/"), null);
    assert.equal(idClientFor("scalvs", "https://scalvs.app.evil.example/"), null);
    assert.equal(idClientFor("cndctr", "http://cndctr.app/"), null);
    assert.equal(idClientFor("toString", "https://scalvs.app/"), null);
    assert.ok(idClientFor("lbrnth", "https://lbrnth.app/"));
    assert.equal(idClientFor("lbrnth", "http://lbrnth.app/"), null);
    assert.equal(idClientFor("lbrnth", "https://lbrnth.app.evil.example/"), null);
    assert.equal(idClientFor("lbrnth", "https://lbrnth.app/#repo"), null);
  });

  it("lets the Cumulus Apple app return only to its own callback", () => {
    assert.ok(idClientFor("cumulus-apple", "cumulus://oauth/callback"));
    assert.equal(idClientFor("cumulus-apple", "cumulus://oauth/callback/x"), null);
    assert.equal(idClientFor("cumulus-apple", "cumulus://evil/callback"), null);
    assert.equal(idClientFor("cumulus-apple", "evil://oauth/callback"), null);
    assert.equal(idClientFor("cumulus-apple", "https://mail.cumuluscloud.app/"), null);
    assert.equal(idClientFor("cumulus-mail", "cumulus://oauth/callback"), null);
    assert.equal(idClientFor("cumulus-apple", "javascript:alert(1)"), null);
  });

  it("signs MIL products in through OPID on its own origins only", () => {
    assert.ok(idClientFor("opid", "https://odin.infinitumcorporation.ai/ops"));
    assert.ok(idClientFor("opid", "https://mil.infinitumcorporation.ai/"));
    assert.ok(idClientFor("opid", "opid://oauth/callback"));
    // A MIL redirect is never satisfied by a consumer host.
    assert.equal(idClientFor("opid", "https://mail.cumuluscloud.app/"), null);
    assert.equal(idClientFor("opid", "https://odin.infinitumcorporation.ai.evil.example/"), null);
    assert.equal(idClientFor("opid", "http://odin.infinitumcorporation.ai/"), null);
    // The consumer clients don't take the MIL scheme either.
    assert.equal(idClientFor("spectre", "opid://oauth/callback"), null);
  });

  it("lets Infinitum developers sign in on developer.infinitumcorporation.ai only", () => {
    assert.ok(idClientFor("developer", "https://developer.infinitumcorporation.ai/"));
    assert.equal(idClientFor("developer", "https://infinitumcorporation.ai/"), null);
    assert.equal(idClientFor("developer", "http://developer.infinitumcorporation.ai/"), null);
    assert.equal(idClientFor("infinitum", "https://developer.infinitumcorporation.ai/"), null);
  });

  it("lets Conjure Russia sign in on its two hostnames only", () => {
    assert.ok(idClientFor("conjure", "https://conjure-ru.infinitumcorporation.ai/auth/cid/callback"));
    assert.ok(idClientFor("conjure", "https://conjure.infinitumcorporation.ai/auth/cid/callback"));
    assert.equal(idClientFor("conjure", "http://conjure.infinitumcorporation.ai/auth/cid/callback"), null);
    assert.equal(idClientFor("conjure", "https://conjure.infinitumcorporation.ai.evil.example/"), null);
    assert.equal(idClientFor("conjure", "http://conjure-ru.infinitumcorporation.ai/auth/cid/callback"), null);
    assert.equal(idClientFor("conjure", "https://conjure-ru-preview.infinitumcorporation.ai/auth/cid/callback"), null);
    assert.equal(idClientFor("conjure", "https://conjure-ru.infinitumcorporation.ai.evil.example/"), null);
    assert.equal(idClientFor("infinitum", "https://conjure-ru.infinitumcorporation.ai/"), null);
  });

  it("lets Nøde sign in on node.infinitumcorporation.ai over https only", () => {
    assert.equal(idClientFor("node", "https://node.infinitumcorporation.ai/#/host"), null, "a fragment is never a redirect");
    assert.equal(idClientFor("node", "https://node.infinitumcorporation.ai/?tab=host")?.app, "node");
    assert.equal(idClientFor("node", "http://node.infinitumcorporation.ai/"), null);
    assert.equal(idClientFor("node", "http://127.0.0.1:8080/"), null, "public product: no loopback");
    assert.equal(idClientFor("node", "https://node.infinitumcorporation.ai.evil.example/"), null);
    assert.equal(idClientFor("infinitum", "https://node.infinitumcorporation.ai/"), null);
    assert.equal(idClientFor("node", "https://node-ru.infinitumcorporation.ai/")?.app, "node", "Russian mirror");
    assert.equal(idClientFor("node", "https://node-ru.web.app/")?.app, "node", "Russian mirror, Firebase address");
  });

  it("lets the Russia copies of the corporation and VEIL VPN sites sign in", () => {
    assert.ok(idClientFor("infinitum", "https://ru.infinitumcorporation.ai/"));
    assert.ok(idClientFor("veil-vpn", "https://ru.infinitumveilvpn.app/account"));
    assert.equal(idClientFor("infinitum", "http://ru.infinitumcorporation.ai/"), null);
    assert.equal(idClientFor("infinitum", "https://ru.infinitumcorporation.ai.evil.example/"), null);
    assert.equal(idClientFor("veil-vpn", "https://ru.infinitumcorporation.ai/"), null);
    assert.equal(idClientFor("infinitum", "https://ru.infinitumveilvpn.app/"), null);
  });

  it("lets internal tools return to a loopback port, and nobody else", () => {
    assert.ok(idClientFor("1mind", "http://127.0.0.1:4400/auth/cid/callback"));
    assert.ok(idClientFor("conjure", "http://localhost:4317/auth/cid/callback"));
    assert.ok(idClientFor("eidetic-admin", "http://127.0.0.1:43112/"));
    assert.ok(idClientFor("eidetic-reviewer", "http://localhost:43111/"));
    assert.equal(idClientFor("1mind", "http://127.0.0.1/auth/cid/callback"), null, "a port is required");
    assert.equal(idClientFor("1mind", "http://evil.example:4400/"), null);
    assert.equal(idClientFor("1mind", "https://127.0.0.1:4400/"), null);
    assert.equal(idClientFor("scalvs", "http://127.0.0.1:8080/"), null, "public products never return to loopback");
    assert.ok(idClientFor("architect", "https://ldhkkbpfacheloapjlgnalmbaciameec.chromiumapp.org/"));
  });

  it("allows a product return that carries an https redirect in the query", () => {
    const next = "/api/id/authorize?redirect_uri=" + encodeURIComponent("https://scalvs.app/signed-in");
    assert.equal(safeProductReturn(next), next);
    assert.equal(safeProductReturn("//evil.example/api/id/authorize"), null);
    assert.equal(safeProductReturn("/api/id/../auth"), null);
    assert.equal(safeProductReturn("https://evil.example/api/id/authorize"), null);
  });
});

describe("OIDC signing key", () => {
  it("stays off when the secret is missing or unusable", () => {
    assert.equal(loadOidcSigner(undefined), null);
    assert.equal(loadOidcSigner("  "), null);
    assert.equal(loadOidcSigner("not-json"), null);
    assert.equal(loadOidcSigner(JSON.stringify({ kty: "oct", k: "aa" })), null);
  });

  it("signs and verifies without putting the private key in the JWKS", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const key = signerFromJwk({ ...privateKey.export({ format: "jwk" }), kid: "k" });
    const token = key.sign({ iss: "https://id.example/realms/cumulus", sub: "cid_1", aud: "scalvs", exp: Math.floor(Date.now() / 1000) + 60 });
    const claims = verifyOidcToken(token, key, { issuer: "https://id.example/realms/cumulus", now: new Date(), audience: "scalvs" });
    assert.equal(claims.sub, "cid_1");
    assert.equal(key.publicJwk().d, undefined);
    assert.equal(JSON.stringify(key.publicJwk()).includes('"d"'), false);
  });
});
