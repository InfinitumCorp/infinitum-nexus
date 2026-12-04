import assert from "node:assert/strict";
import { CidService } from "@infinitum/cid";
import { Ledger, generateSigner } from "@infinitum/firmament";
import { VirtualAuthenticator } from "../../cid/src/testing/virtual-authenticator.ts";
import { CidLabyrinth, MemoryStorage } from "./index.ts";

/** Test-only: a real passkey CID session with LBRNTH consent and a provisioned, entitled organization. */
export async function authenticatedSetup() {
  let now = new Date("2026-11-07T03:20:00Z");
  const signer = generateSigner(); const ledger = new Ledger(undefined, { authorizedSigners: [signer.publicKey] });
  const cid = new CidService({ ledger, signer, rpId: "localhost", origins: ["http://localhost"], clock: () => now });
  const account = await cid.createAccount({ username: "labyrinth-owner" });
  const org = await cid.createOrganization("Client", account.cid);
  const authenticator = new VirtualAuthenticator();
  const registration = await cid.startAuthenticatorRegistration(account.cid, "passkey");
  const credential = await cid.finishAuthenticatorRegistration(account.cid, authenticator.create({ challenge: registration.challenge, rpId: "localhost", origin: "http://localhost" }), { kind: "passkey" });
  const challenge = await cid.startSignIn();
  const signIn = await cid.finishSignIn(authenticator.get({ credentialId: credential.credentialId, challenge: challenge.challenge, origin: "http://localhost" }), "test");
  assert.equal(signIn.status, "ok"); if (signIn.status !== "ok") throw new Error("Unexpected MFA");
  await cid.grant(account.cid, "LBRNTH", ["repo:read", "repo:write", "repo:admin"]);
  let paid = true;
  const auth = new CidLabyrinth(cid.syncView(), { entitled: id => paid && id === org.id, storage: new MemoryStorage(), clock: () => now });
  auth.provision(signIn.token);
  return { cid, account, org, auth, token: signIn.token, session: signIn.session, setPaid: (value: boolean) => { paid = value; }, advance: (ms: number) => { now = new Date(now.getTime() + ms); }, expire: () => { now = new Date(now.getTime() + 31 * 86400000); } };
}
