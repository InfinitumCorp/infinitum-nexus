import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { CidService, OpidIssuer, assuranceOf, atLeast, stronger } from "./index.ts";
import { VirtualAuthenticator } from "./testing/virtual-authenticator.ts";
import { testRepository } from "./testing/copying-repository.ts";

const RP_ID = "id.cumuluscloud.app";
const ORIGIN = "https://id.cumuluscloud.app";

function setup(start = new Date("2026-12-06T12:00:00Z")) {
  let now = start;
  const signer = generateSigner();
  const ledger = new Ledger(undefined, { authorizedSigners: [signer.publicKey] });
  const cid = new CidService({ ledger, signer, rpId: RP_ID, origins: [ORIGIN], clock: () => now, repository: testRepository() });
  const opid = new OpidIssuer(cid, { clock: () => now });
  opid.putOrganization({ id: "org-odin", name: "Task Force Atlas", domain: "cumuluscloud.app", methods: ["security-key", "sso"], floor: "AAL2" });
  return { cid, ledger, opid, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

/** An account with a security key attached, signed in through it. */
async function operator(cid: CidService, username = "alex") {
  const auth = new VirtualAuthenticator({ userVerifying: false });
  const account = await cid.createAccount({ username });
  const opts = await cid.startAuthenticatorRegistration(account.cid, "security-key");
  const reg = auth.create({ challenge: opts.challenge, origin: ORIGIN, rpId: RP_ID });
  const key = await cid.finishAuthenticatorRegistration(account.cid, reg, { kind: "security-key" });
  const { challenge } = await cid.startSignIn();
  const signed = await cid.finishSignIn(auth.get({ credentialId: key.credentialId, challenge, origin: ORIGIN }), "Rugged laptop");
  if (signed.status !== "ok") throw new Error("sign-in failed");
  return { account, sessionId: signed.session.id };
}

describe("assurance levels", () => {
  it("rates a synced passkey below a security key", () => {
    assert.equal(assuranceOf({ method: "passkey" }), "AAL1");
    assert.equal(assuranceOf({ method: "security-key" }), "AAL2");
    assert.equal(assuranceOf({ method: "sso" }), "AAL3");
  });

  it("a step-up method raises the base and never lowers it", () => {
    assert.equal(assuranceOf({ method: "passkey+totp" }), "AAL2");
    assert.equal(assuranceOf({ method: "sso" }), "AAL3");
    assert.equal(assuranceOf(undefined), "AAL1");
  });

  it("compares levels in order", () => {
    assert.equal(stronger("AAL1", "AAL3"), "AAL3");
    assert.equal(atLeast("AAL3", "AAL2"), true);
    assert.equal(atLeast("AAL1", "AAL2"), false);
  });
});

describe("OPID", () => {
  it("refuses an account that isn't on the roster", async () => {
    const { cid, opid } = setup();
    opid.putOrganization({ id: "other", name: "Elsewhere", domain: "example.org", methods: ["sso"], floor: "AAL1" });
    const { account, sessionId } = await operator(cid);
    // Move every organization off the account's domain except an unrelated one.
    opid.organization("org-odin")!.domain = "taskforce.mil";
    const verdict = await opid.assess(account, sessionId);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.refusal, "not_in_organization");
  });

  it("refuses without a session", async () => {
    const { cid, opid } = setup();
    const account = await cid.createAccount({ username: "sam" });
    const verdict = await opid.assess(account, undefined);
    assert.equal(verdict.refusal, "no_session");
    assert.match(verdict.reason!, /Sign in again/);
  });

  it("refuses a passkey-only sign-in where the organization wants a security key", async () => {
    const { cid, opid } = setup();
    const auth = new VirtualAuthenticator();
    const account = await cid.createAccount({ username: "passkeyonly" });
    const opts = await cid.startAuthenticatorRegistration(account.cid, "passkey");
    const key = await cid.finishAuthenticatorRegistration(account.cid, auth.create({ challenge: opts.challenge, origin: ORIGIN, rpId: RP_ID }), { kind: "passkey" });
    const { challenge } = await cid.startSignIn();
    const signed = await cid.finishSignIn(auth.get({ credentialId: key.credentialId, challenge, origin: ORIGIN }), "Phone");
    if (signed.status !== "ok") throw new Error("sign-in failed");

    const verdict = await opid.assess(account, signed.session.id);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.refusal, "weak_authenticator");
    assert.equal(verdict.authenticators.securityKeys, 0);
  });

  it("mints a pass for a qualifying session and gives assurance", async () => {
    const { cid, opid } = setup();
    const { account, sessionId } = await operator(cid);
    const pass = await opid.mintPass(account, sessionId, { product: "odin", route: "/ops/board" });
    assert.ok(!("ok" in pass));
    assert.equal(pass.assurance, "AAL2");
    assert.equal(pass.route, "/ops/board");
    assert.equal(pass.cid, account.cid);
  });

  it("redeems a pass exactly once, and only for the product that asked", async () => {
    const { cid, opid } = setup();
    const { account, sessionId } = await operator(cid);
    const pass = await opid.mintPass(account, sessionId, { product: "odin" });
    assert.ok(!("ok" in pass));

    assert.equal(opid.redeem(pass.value, "spectre"), null, "another product can't take it");
    assert.equal(opid.redeem(pass.value, "odin")?.cid, account.cid);
    assert.equal(opid.redeem(pass.value, "odin"), null, "a second redemption fails");
  });

  it("lets a pass expire", async () => {
    const { cid, opid, advance } = setup();
    const { account, sessionId } = await operator(cid);
    const pass = await opid.mintPass(account, sessionId, { product: "odin" });
    assert.ok(!("ok" in pass));
    advance(91_000);
    assert.equal(opid.redeem(pass.value, "odin"), null);
    assert.deepEqual(opid.passesOf(account.cid), []);
  });

  it("returns a refusal instead of a pass, so the caller can explain it", async () => {
    const { cid, opid } = setup();
    const account = await cid.createAccount({ username: "nosession" });
    const result = await opid.mintPass(account, undefined, { product: "odin" });
    assert.ok("ok" in result);
    assert.equal(result.ok, false);
  });

  it("lists the roster and cuts a machine off", async () => {
    const { cid, opid } = setup();
    const { account, sessionId } = await operator(cid);
    const roster = await opid.roster(account);
    assert.equal(roster.sessions.length, 1);
    assert.equal(roster.sessions[0]!.assurance, "AAL2");
    assert.equal(roster.authenticators[0]!.kind, "security-key");

    await opid.revokeSession(account, sessionId, account.cid);
    assert.deepEqual((await opid.roster(account)).sessions, []);
    assert.equal((await opid.assess(account, sessionId)).refusal, "no_session");
  });

  it("suspending an organization cuts its passes and refuses until lifted", async () => {
    const { cid, opid } = setup();
    const { account, sessionId } = await operator(cid);
    const pass = await opid.mintPass(account, sessionId, { product: "odin" });
    assert.ok(!("ok" in pass));

    assert.equal(opid.revokeOrganization("org-odin"), 1);
    assert.equal(opid.redeem(pass.value, "odin"), null);
    assert.equal((await opid.assess(account, sessionId)).refusal, "organization_suspended");
  });

  it("refuses an unknown organization on suspend", () => {
    const { opid } = setup();
    assert.throws(() => opid.revokeOrganization("nobody"), /No organization/);
  });
});
