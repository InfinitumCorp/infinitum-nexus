import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { CidService, registerProductIdp, signerFromJwk, type OidcSigner, type SocialCredentials } from "./index.ts";

function oidcKey(): OidcSigner {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return signerFromJwk({ ...privateKey.export({ format: "jwk" }), kid: "authorize-hint-test" });
}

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

const GOOGLE: SocialCredentials = { clientId: "g-id", clientSecret: "g-secret" };
const APPLE_CREDS: SocialCredentials = {
  clientId: "app.cumuluscloud.id.signin",
  apple: { teamId: "TEAMTEST01", keyId: "KEYTEST001", privateKeyPem: "unused-in-this-test" },
};

/** Builds the real product IdP routes against a CID with the given social providers configured. */
function harness(providers: Record<string, SocialCredentials>) {
  const signer = generateSigner();
  const cid = new CidService({
    ledger: new Ledger(undefined, { authorizedSigners: [signer.publicKey] }),
    signer,
    rpId: "id.cumuluscloud.app",
    origins: ["https://id.cumuluscloud.app"],
    social: { providers: providers as never },
  });
  const routes = new Map<string, (ctx: any) => unknown>();
  registerProductIdp({
    route: (method, path, handler) => void routes.set(`${method} ${path}`, handler),
    cid,
    origin: "https://id.cumuluscloud.app",
    device: () => "test",
    need: () => {},
    Redirect,
    HttpError,
    signer: oidcKey(),
  });
  const authorize = routes.get("GET /api/id/authorize")!;
  const query = (extra: Record<string, string> = {}) => {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    return new URLSearchParams({
      client_id: "cumulus-apple",
      redirect_uri: "cumulus://oauth/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st-1",
      nonce: "n-1",
      ...extra,
    });
  };
  return {
    cid,
    run: async (q: URLSearchParams) => await authorize({ query: q, req: { headers: {} }, res: { setHeader() {}, removeHeader() {} } }) as Redirect,
    query,
  };
}

describe("authorize with a provider hint (Continue with Google / Sign in with Apple)", () => {
  it("starts Google at once and resumes the same authorize request without the hint", async () => {
    const h = harness({ google: GOOGLE });
    const q = h.query({ provider: "google" });
    const back = await h.run(q);
    assert.ok(back instanceof Redirect, "a signed-out request is redirected");
    const url = new URL(back.location, "https://id.cumuluscloud.app");
    assert.equal(url.pathname, "/api/auth/oauth/google/start");
    const next = new URL(url.searchParams.get("next")!, "https://id.cumuluscloud.app");
    assert.equal(next.pathname, "/api/id/authorize");
    assert.equal(next.searchParams.get("provider"), null, "the resumed request carries no hint");
    assert.equal(next.searchParams.get("client_id"), "cumulus-apple");
    assert.equal(next.searchParams.get("code_challenge"), q.get("code_challenge"));
    assert.equal(next.searchParams.get("state"), "st-1");
    assert.equal(next.searchParams.get("nonce"), "n-1");
  });

  it("falls back to the sign-in page when the hinted provider is not enabled on this server", async () => {
    const h = harness({ google: GOOGLE });
    const back = await h.run(h.query({ provider: "apple" }));
    const url = new URL(back.location, "https://id.cumuluscloud.app");
    assert.equal(url.pathname, "/", "Apple is off here, so the normal sign-in page opens");
    assert.ok((url.searchParams.get("for") ?? "").length > 0, "the requesting product is named on the page");
    assert.equal(new URL(url.searchParams.get("next")!, "https://id.cumuluscloud.app").searchParams.get("provider"), null);
  });

  it("ignores any other provider value and opens the sign-in page", async () => {
    const h = harness({ google: GOOGLE });
    for (const provider of ["github", "cognito", "GOOGLE", "google;evil", ""]) {
      const url = new URL((await h.run(h.query({ provider }))).location, "https://id.cumuluscloud.app");
      assert.equal(url.pathname, "/", `hint ${JSON.stringify(provider)} must not start a provider`);
    }
  });

  it("with no hint, the sign-in page opens as before", async () => {
    const h = harness({ google: GOOGLE });
    const url = new URL((await h.run(h.query())).location, "https://id.cumuluscloud.app");
    assert.equal(url.pathname, "/");
  });

  it("Create a Cumulus ID is passed through with prompt=create", async () => {
    const h = harness({ google: GOOGLE });
    const url = new URL((await h.run(h.query({ prompt: "create" }))).location, "https://id.cumuluscloud.app");
    assert.equal(url.pathname, "/");
    assert.equal(url.searchParams.get("create"), "1");
  });

  it("starts Apple when Apple is configured on this server", async () => {
    const h = harness({ apple: APPLE_CREDS });
    const url = new URL((await h.run(h.query({ provider: "apple" }))).location, "https://id.cumuluscloud.app");
    assert.equal(url.pathname, "/api/auth/oauth/apple/start");
  });

  it("only lists providers this server actually has, so the hint can never offer a missing one", async () => {
    const h = harness({ google: GOOGLE });
    assert.deepEqual(h.cid.socialProvidersEnabled().map((p: { id: string }) => p.id), ["google"]);
  });

  it("a signed-in request is not sent through a provider at all", async () => {
    const h = harness({ google: GOOGLE });
    const account = await h.cid.createAccount({ username: "hint-user" });
    const { session } = await (h.cid as any).issueSession(account.cid, "browser", "passkey");
    const q = h.query({ provider: "google" });
    const back = await authorizeSigned(h, q, account, session.id);
    assert.ok(!back.location.includes("/api/auth/oauth/"), "no provider start for a signed-in person");
    assert.ok(back.location.startsWith("cumulus://oauth/callback?"), "the code goes straight back to the app");
  });
});

async function authorizeSigned(h: ReturnType<typeof harness>, q: URLSearchParams, account: unknown, sessionId: string) {
  const routes = new Map<string, (ctx: any) => unknown>();
  registerProductIdp({
    route: (method, path, handler) => void routes.set(`${method} ${path}`, handler),
    cid: h.cid,
    origin: "https://id.cumuluscloud.app",
    device: () => "test",
    need: () => {},
    Redirect,
    HttpError,
    signer: oidcKey(),
  });
  return await routes.get("GET /api/id/authorize")!({
    query: q,
    user: { account, sessionId },
    req: { headers: {} },
    res: { setHeader() {}, removeHeader() {} },
  }) as Redirect;
}
