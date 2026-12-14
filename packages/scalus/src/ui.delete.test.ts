/**
 * The Delete buttons on saved agents and teams: public/app.js on a minimal DOM, against the real server.
 * JWKS is a local keypair. Nothing calls the Cumulus issuer.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { CUMULUS_ISSUER } from "./cumulus-auth.ts";
import { createScalvsServer } from "./http.ts";

const NOW = new Date("2026-12-14T05:00:00Z");
const SECONDS = Math.floor(NOW.getTime() / 1000);

function localIssuer() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "ui-delete", alg: "RS256", use: "sig" };
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { iss: CUMULUS_ISSUER, aud: "scalvs", sub: "cid_alex", iat: SECONDS, nbf: SECONDS - 5, exp: SECONDS + 600 };
  const body = `${enc({ alg: "RS256", kid: "ui-delete" })}.${enc(claims)}`;
  const token = `${body}.${sign("sha256", Buffer.from(body), privateKey).toString("base64url")}`;
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url === `${CUMULUS_ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: CUMULUS_ISSUER, jwks_uri: `${CUMULUS_ISSUER}/protocol/openid-connect/certs` });
    }
    if (url === `${CUMULUS_ISSUER}/protocol/openid-connect/certs`) return Response.json({ keys: [jwk] });
    throw new Error(`refused ${url}`);
  };
  return { token, fetchImpl };
}

/** Just enough of an element for app.js. */
class Element {
  children: Element[] = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, (event: unknown) => unknown> = {};
  textContent = "";
  value = "";
  type = "";
  name = "";
  hidden = false;
  addEventListener(type: string, listener: (event: unknown) => unknown) { this.listeners[type] = listener; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Element[]) { this.children = nodes; }
  async click() { await this.listeners.click?.({}); }
}

describe("SCALVS web app delete controls", () => {
  const idp = localIssuer();
  const server = createScalvsServer({ origin: "http://127.0.0.1", fetchImpl: idp.fetchImpl, now: () => NOW });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("deletes a saved team, then its agent, only after confirmation", async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const request = (path: string, init: RequestInit = {}) =>
      fetch(base + path, { ...init, headers: { ...(init.headers as Record<string, string>), connection: "close" } });
    const create = async (path: string, body: unknown) => {
      const res = await request(path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${idp.token}` },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 201, await res.text());
    };
    await create("/v1/agents", { id: "scribe", name: "Scribe", role: "Notes", tools: ["echo"] });
    await create("/v1/teams", { id: "desk", name: "Desk", agentIds: ["scribe"] });

    const elements = new Map<string, Element>();
    const $ = (id: string) => elements.get(id) ?? elements.set(id, new Element()).get(id)!;
    const asked: string[] = [];
    let answer = false;
    const store = new Map<string, string>();
    runInNewContext(readFileSync(new URL("../public/app.js", import.meta.url), "utf8"), {
      document: { getElementById: $, createElement: () => new Element(), createTextNode: () => new Element() },
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
      confirm: (message: string) => { asked.push(message); return answer; },
      fetch: request,
    });

    $("token").value = idp.token;
    await $("sign-in-button").click();
    assert.equal($("auth-status").textContent, "Signed in.");
    const button = (list: string) => $(list).children[0]!.children[0]!;
    assert.equal(button("agent-list").attributes["aria-label"], "Delete Scribe");

    await button("team-list").click();
    assert.deepEqual(asked, ["Delete Desk?"]);
    assert.equal($("team-list").children.length, 1, "cancelled: the team stays");

    answer = true;
    await button("agent-list").click();
    assert.equal($("run-output").textContent, "agent is in a team: delete the team first");
    assert.equal($("agent-list").children.length, 1);

    await button("team-list").click();
    assert.equal($("team-list").children.length, 0);
    await button("agent-list").click();
    assert.equal($("agent-list").children.length, 0);
    assert.equal($("run-agent").children.length, 0);
  });
});
