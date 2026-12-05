/*
 * Cumulus://ID sign-in page for products. /realms/cumulus/protocol/openid-connect/auth sends a
 * signed-out person here as /?next=<authorize URL>&for=<product>. After sign-in or sign-up we go
 * back to `next`, so the authorize request finishes and returns the person to the product.
 */
const $ = (sel) => document.querySelector(sel);
const OIDC_PREFIX = "/realms/cumulus/protocol/openid-connect/";

/** Same-origin path under the OpenID Connect endpoints, or "". Never an open redirect. */
function safeNext(value) {
  try {
    if (!value || value.length > 3500 || /[\u0000-\u001f\]/.test(value) || value.startsWith("//")) return "";
    const u = new URL(value, location.origin);
    if (u.origin !== location.origin || !(u.pathname.startsWith(OIDC_PREFIX) || u.pathname === "/api/id/authorize") || u.pathname.includes("..")) return "";
    return u.pathname + u.search;
  } catch { return ""; }
}

const params = new URLSearchParams(location.search);
const next = safeNext(params.get("next"));
const product = (params.get("for") || "").slice(0, 60);
if (product) $("#for").textContent = `Sign in to continue to ${product}`;

const b64uToBuf = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0)).buffer;
const bufToB64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json", "x-spectre": "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: res.status });
  return data;
}

async function createPasskey(o) {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: b64uToBuf(o.challenge),
      rp: o.rp,
      user: { id: b64uToBuf(o.user.id), name: o.user.name, displayName: o.user.displayName },
      pubKeyCredParams: o.pubKeyCredParams,
      authenticatorSelection: o.authenticatorSelection,
      excludeCredentials: o.excludeCredentials.map((c) => ({ type: "public-key", id: b64uToBuf(c.id) })),
      attestation: "none",
      timeout: o.timeout,
    },
  });
  return { clientDataJSON: bufToB64u(cred.response.clientDataJSON), attestationObject: bufToB64u(cred.response.attestationObject) };
}

async function usePasskey(o) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: b64uToBuf(o.challenge),
      rpId: o.rpId,
      allowCredentials: o.allowCredentials.map((c) => ({ type: "public-key", id: b64uToBuf(c.id) })),
      userVerification: o.userVerification,
      timeout: o.timeout,
    },
  });
  return {
    credentialId: bufToB64u(cred.rawId),
    clientDataJSON: bufToB64u(cred.response.clientDataJSON),
    authenticatorData: bufToB64u(cred.response.authenticatorData),
    signature: bufToB64u(cred.response.signature),
  };
}

const err = $("#err");
const fail = (e) => { err.textContent = e.name === "NotAllowedError" ? "Sign-in was cancelled." : e.message; };

/** Always continue to `next` so the authorize request finishes. Without a valid one, say so. */
function goBack() {
  if (next) { location.assign(next); return; }
  err.textContent = "This sign-in link is incomplete. Start again from the product you were using.";
}

async function finishSignIn(response) {
  const r = await api("POST", "/api/auth/signin/finish", { response });
  if (r.status === "mfa_required") {
    const code = prompt("Enter the 6-digit code from your authenticator app");
    if (!code) throw new Error("Sign-in needs your authenticator code.");
    await api("POST", "/api/auth/mfa", { mfaToken: r.mfaToken, code });
  }
  goBack();
}

// Only the providers the server reports as configured.
api("GET", "/api/auth/providers").then((providers) => {
  const q = next ? `?next=${encodeURIComponent(next)}` : "";
  const social = $("#social");
  for (const p of Array.isArray(providers) ? providers : []) {
    const a = document.createElement("a");
    a.className = "btn";
    a.href = `/api/auth/oauth/${encodeURIComponent(p.id)}/start${q}`;
    a.textContent = `Continue with ${p.label}`;
    social.append(a);
  }
}).catch(() => {});

if (!next) err.textContent = "This sign-in link is incomplete. Start again from the product you were using.";
if (params.get("create") === "1") $("#username").focus();

$("#signin").onclick = async () => {
  err.textContent = "";
  try {
    const { options } = await api("POST", "/api/auth/signin", {});
    await finishSignIn(await usePasskey(options));
  } catch (e) { fail(e); }
};

$("#signup").onclick = async () => {
  err.textContent = "";
  const username = $("#username").value.trim();
  if (!username) { err.textContent = "Choose a username first."; return; }
  try {
    const { cid, options } = await api("POST", "/api/auth/signup", { username });
    const response = await createPasskey(options);
    const done = await api("POST", "/api/auth/signup/finish", { cid, response });
    await finishSignIn(await usePasskey(done.options));
  } catch (e) { fail(e); }
};
