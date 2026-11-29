/**
 * William Aaron Turner is the permanent platform admin. The claim is minted by the
 * issuer from the mailbox. It is not a row an admin screen can clear.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { CidService, registerProductIdp, signerFromJwk, verifyOidcToken, oidcDiscovery, type OidcSigner } from "./index.ts";
import {
  PLATFORM_ADMIN_EMAIL,
  PLATFORM_ADMIN_EMAIL_ALIAS,
  claimsArePermanentPlatformAdmin,
  isPermanentPlatformAdmin,
  isPlatformAdminEmail,
} from "./platform-admin.ts";

class Redirect {
  location: string;
  constructor(location: string) {
    this.location = location;
  }
}
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function oidcKey(): OidcSigner {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return signerFromJwk({ ...privateKey.export({ format: "jwk" }), kid: "platform-admin-test" });
}

function cidService(extra: { social?: ConstructorParameters<typeof CidService>[0]["social"] } = {}) {
  const signer = generateSigner();
  return new CidService({
    ledger: new Ledger(undefined, { authorizedSigners: [signer.publicKey] }),
    signer,
    rpId: "id.cumuluscloud.app",
    origins: ["https://id.cumuluscloud.app"],
    ...extra,
  });
}

/** The real issuer routes, called directly, the same way Drive's issuer test does. */
function issuer(signer: OidcSigner) {
  const cid = cidService();
  const routes = new Map<string, (ctx: any) => unknown>();
  registerProductIdp({
    route: (method, path, handler) => void routes.set(`${method} ${path}`, handler),
    cid,
    origin: "https://id.cumuluscloud.app",
    device: () => "test",
    need: () => {},
    Redirect,
    HttpError,
    signer,
  });
  const res = { setHeader() {}, removeHeader() {} };
  const tokenFor = async (username: string, client = "cumulus-mail", redirect = "https://mail.cumuluscloud.app/inbox") => {
    const existing = await cid.cidForUsername(username);
    const account = existing ? await cid.getAccount(existing) : await cid.createAccount({ username });
    const { session } = await (cid as any).issueSession(account.cid, "browser", "passkey");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const query = new URLSearchParams({
      client_id: client,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "s",
      nonce: "n",
    });
    const back = (await routes.get("GET /api/id/authorize")!({
      query,
      user: { account, sessionId: session.id },
      req: { headers: {} },
      res,
    })) as Redirect;
    const code = new URL(back.location).searchParams.get("code")!;
    const out = (await routes.get("POST /api/id/token")!({
      body: { code, code_verifier: verifier, client_id: client, redirect_uri: redirect },
      req: { headers: {} },
      res,
    })) as { access_token: string; id_token: string; profile: { email: string; platform_admin?: boolean } };
    const userinfo = (await routes.get("GET /api/id/userinfo")!({
      req: { headers: { authorization: `Bearer ${out.access_token}` } },
      res,
    })) as { email: string; platform_admin?: boolean };
    return { out, userinfo, account };
  };
  return { cid, tokenFor };
}

describe("permanent platform admin mailbox", () => {
  it("recognizes the live address and the cumulusmail.app alias, and not the typed typo", () => {
    assert.equal(isPlatformAdminEmail("william@cumuluscloud.app"), true);
    assert.equal(isPlatformAdminEmail(" William@CumulusCloud.app "), true);
    assert.equal(isPlatformAdminEmail(PLATFORM_ADMIN_EMAIL_ALIAS), true);
    assert.equal(isPlatformAdminEmail("William@Cumulusmail.app"), true);
    assert.equal(isPlatformAdminEmail("Willaim@Cumulusmail.app"), false);
    assert.equal(isPlatformAdminEmail("willaim@cumuluscloud.app"), false);
    assert.equal(isPlatformAdminEmail("william@cumulusmail.com"), false);
    assert.equal(isPlatformAdminEmail("william@cumuluscloud.app.evil.example"), false);
    assert.equal(isPlatformAdminEmail(""), false);
    assert.equal(isPlatformAdminEmail(null), false);
  });

  it("requires the username and the mailbox together", () => {
    assert.equal(isPermanentPlatformAdmin({ username: "william", mailAddress: PLATFORM_ADMIN_EMAIL }), true);
    assert.equal(isPermanentPlatformAdmin({ username: "William", mailAddress: PLATFORM_ADMIN_EMAIL_ALIAS }), true);
    assert.equal(isPermanentPlatformAdmin({ username: "grace", mailAddress: PLATFORM_ADMIN_EMAIL }), false);
    assert.equal(isPermanentPlatformAdmin({ username: "william", mailAddress: "william@gmail.com" }), false);
    assert.equal(isPermanentPlatformAdmin({ mailAddress: PLATFORM_ADMIN_EMAIL }), false);
  });

  it("trusts the claim only together with a verified admin email", () => {
    assert.equal(claimsArePermanentPlatformAdmin({ platform_admin: true, email: PLATFORM_ADMIN_EMAIL, email_verified: true }), true);
    assert.equal(claimsArePermanentPlatformAdmin({ platform_admin: true, email: "William@Cumulusmail.app", email_verified: true }), true);
    assert.equal(claimsArePermanentPlatformAdmin({ platform_admin: true, email: "Willaim@Cumulusmail.app", email_verified: true }), false);
    assert.equal(claimsArePermanentPlatformAdmin({ platform_admin: true, email: PLATFORM_ADMIN_EMAIL, email_verified: false }), false);
    assert.equal(claimsArePermanentPlatformAdmin({ platform_admin: true, email: PLATFORM_ADMIN_EMAIL, email_verified: "true" }), false);
    assert.equal(claimsArePermanentPlatformAdmin({ platform_admin: "true", email: PLATFORM_ADMIN_EMAIL, email_verified: true }), false);
    assert.equal(claimsArePermanentPlatformAdmin({ email: PLATFORM_ADMIN_EMAIL, email_verified: true }), false);
    assert.equal(claimsArePermanentPlatformAdmin({ platform_admin: true, email: "grace@cumuluscloud.app", email_verified: true }), false);
    assert.equal(claimsArePermanentPlatformAdmin(null), false);
  });
});

describe("issuer tokens for the platform admin", () => {
  it("puts platform_admin on every product token for william, and on nobody else", async () => {
    const key = oidcKey();
    const id = issuer(key);
    const previous = process.env.CID_PLATFORM_ADMIN;
    process.env.CID_PLATFORM_ADMIN = "0";
    try {
      const william = await id.tokenFor("william", "fabric", "https://infinitumfabric.app/api/auth/callback");
      const mail = await id.tokenFor("william");
      const grace = await id.tokenFor("grace", "scalvs", "https://scalvs.app/home");
      for (const minted of [william, mail]) {
        for (const jwt of [minted.out.access_token, minted.out.id_token]) {
          const claims = verifyOidcToken(jwt, key, { issuer: id.cid.issuer, now: new Date() });
          assert.equal(claimsArePermanentPlatformAdmin(claims), true);
          assert.equal(claims.email, PLATFORM_ADMIN_EMAIL);
          assert.equal(claims.email_verified, true);
          assert.equal(claims.preferred_username, "william");
        }
        assert.equal(minted.out.profile.email, PLATFORM_ADMIN_EMAIL);
        assert.equal(minted.out.profile.platform_admin, true);
        assert.equal(minted.userinfo.email, PLATFORM_ADMIN_EMAIL);
        assert.equal(minted.userinfo.platform_admin, true);
      }
      assert.equal(william.out.profile.email, mail.out.profile.email);
      const other = verifyOidcToken(grace.out.id_token, key, { issuer: id.cid.issuer, now: new Date(), audience: "scalvs" });
      assert.equal("platform_admin" in other, false);
      assert.equal(claimsArePermanentPlatformAdmin(other), false);
      assert.equal(grace.out.profile.platform_admin, undefined);
      assert.equal(grace.userinfo.platform_admin, undefined);
      assert.equal(oidcDiscovery(id.cid.issuer, "ES256").claims_supported.includes("platform_admin"), true);
    } finally {
      if (previous === undefined) delete process.env.CID_PLATFORM_ADMIN;
      else process.env.CID_PLATFORM_ADMIN = previous;
    }
  });

  it("keeps the claim when the account record is edited, and follows the mailbox", async () => {
    const key = oidcKey();
    const id = issuer(key);
    const first = await id.tokenFor("william");
    const account = await id.cid.getAccount(first.account.cid);
    (account as { platform_admin?: boolean }).platform_admin = false;
    account.identities = [{ provider: "google", subject: "g-william", email: "someone@gmail.com", linkedAt: account.createdAt }];
    await id.cid.repo.putAccount(account);
    const still = await id.tokenFor("william");
    const claims = verifyOidcToken(still.out.id_token, key, { issuer: id.cid.issuer, now: new Date(), audience: "cumulus-mail" });
    assert.equal(claims.platform_admin, true);
    assert.equal(claims.email, PLATFORM_ADMIN_EMAIL, "a linked provider address does not replace the admin mailbox");

    account.mailAddress = PLATFORM_ADMIN_EMAIL_ALIAS;
    await id.cid.repo.putAccount(account);
    const alias = await id.tokenFor("william");
    const aliasClaims = verifyOidcToken(alias.out.id_token, key, { issuer: id.cid.issuer, now: new Date(), audience: "cumulus-mail" });
    assert.equal(claimsArePermanentPlatformAdmin(aliasClaims), true);
    assert.equal(aliasClaims.email, PLATFORM_ADMIN_EMAIL);

    account.mailAddress = "moved@cumuluscloud.app";
    await id.cid.repo.putAccount(account);
    const moved = await id.tokenFor("william");
    const movedClaims = verifyOidcToken(moved.out.id_token, key, { issuer: id.cid.issuer, now: new Date(), audience: "cumulus-mail" });
    assert.equal("platform_admin" in movedClaims, false);

    const graceId = (await id.cid.cidForUsername("grace")) ?? (await id.cid.createAccount({ username: "grace" })).cid;
    const grace = await id.cid.getAccount(graceId);
    grace.mailAddress = PLATFORM_ADMIN_EMAIL;
    grace.identities = [{ provider: "google", subject: "g-grace", email: PLATFORM_ADMIN_EMAIL, linkedAt: grace.createdAt }];
    await id.cid.repo.putAccount(grace);
    const stolen = await id.tokenFor("grace", "scalvs", "https://scalvs.app/home");
    const stolenClaims = verifyOidcToken(stolen.out.id_token, key, { issuer: id.cid.issuer, now: new Date(), audience: "scalvs" });
    assert.equal("platform_admin" in stolenClaims, false, "another username cannot wear the mailbox");
    assert.equal(claimsArePermanentPlatformAdmin(stolenClaims), false);
  });

  it("lets him register william, and does not give that mailbox to Google or organization SSO", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "g", alg: "RS256", use: "sig" };
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    let nonce = "";
    let challenge = "";
    let clientId = "";
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
      if (/certs|jwks/.test(url.pathname)) return json({ keys: [jwk] });
      if (init?.method === "POST") {
        const form = new URLSearchParams(String(init.body));
        if (createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== challenge) {
          return json({ error: "invalid_grant" }, 400);
        }
        const now = Math.floor(Date.now() / 1000);
        const body = `${enc({ alg: "RS256", kid: "g" })}.${enc({
          iss: "https://accounts.google.com",
          aud: clientId,
          nonce,
          iat: now,
          exp: now + 600,
          sub: "g-william",
          email: "william@gmail.com",
          email_verified: true,
          name: "William",
        })}`;
        const idToken = `${body}.${sign("sha256", Buffer.from(body), privateKey).toString("base64url")}`;
        return json({ access_token: "at", id_token: idToken });
      }
      return json({ error: "not found" }, 404);
    }) as typeof fetch;
    const cid = cidService({ social: { providers: { google: { clientId: "google-client", clientSecret: "gs" } }, fetchImpl } });
    const { url, state } = await cid.startSocialSignIn("google", "https://id.cumuluscloud.app/api/auth/oauth/google/callback");
    const authorize = new URL(url);
    nonce = authorize.searchParams.get("nonce") ?? "";
    challenge = authorize.searchParams.get("code_challenge") ?? "";
    clientId = authorize.searchParams.get("client_id") ?? "";
    const social = await cid.finishSocialSignIn("google", { state, code: "ok", browserState: state }, "Browser");
    assert.equal(social.status, "ok");
    if (social.status !== "ok") return;
    const auto = await cid.getAccount(social.session.cid);
    assert.notEqual(auto.username, "william");
    assert.equal(auto.mailAddress, `${auto.username}@cumuluscloud.app`);
    assert.equal(isPermanentPlatformAdmin(auto), false);

    const admin = await cid.createAccount({ username: "it-admin" });
    const org = await cid.createOrganization("Acme", admin.cid);
    const ssoKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const ssoJwk = { ...ssoKey.publicKey.export({ format: "jwk" }), kid: "sso", alg: "RS256", use: "sig" };
    await cid.configureSso(org.id, admin.cid, {
      issuer: "https://login.acme.example",
      audience: "infinitum-cid",
      jwks: [ssoJwk],
      emailDomain: "acme.example",
    });
    const now = Math.floor(Date.now() / 1000);
    const ssoBody = `${enc({ alg: "RS256", kid: "sso" })}.${enc({
      iss: "https://login.acme.example",
      aud: "infinitum-cid",
      sub: "00u-william",
      email: "william@acme.example",
      email_verified: true,
      iat: now,
      exp: now + 600,
    })}`;
    const ssoToken = `${ssoBody}.${sign("sha256", Buffer.from(ssoBody), ssoKey.privateKey).toString("base64url")}`;
    const member = await cid.signInWithSso(org.id, ssoToken, "Laptop");
    const memberAccount = await cid.getAccount(member.session.cid);
    assert.notEqual(memberAccount.username, "william");
    assert.equal(isPermanentPlatformAdmin(memberAccount), false);
    const explicit = await cid.createAccount({ username: "william" });
    assert.equal(explicit.mailAddress, PLATFORM_ADMIN_EMAIL);
  });
});
