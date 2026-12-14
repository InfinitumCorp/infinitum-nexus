import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { applySetCookies, handle, packJar, unpackJar, parseCookies, rewriteLocation } from "./server.mjs";

test("jar round-trips", () => {
  const jar = { cmail_session: "abc.def", cmail_oauth: "x" };
  assert.deepEqual(unpackJar(packJar(jar)), jar);
  assert.deepEqual(unpackJar("not-valid"), {});
});
test("set-cookie adds and removes", () => {
  let jar = applySetCookies({}, ["cmail_session=tok; HttpOnly; Path=/; Max-Age=2592000; Secure"]);
  assert.deepEqual(jar, { cmail_session: "tok" });
  jar = applySetCookies(jar, ["cmail_oauth=st; Path=/api/auth/oauth; Max-Age=600"]);
  assert.deepEqual(jar, { cmail_session: "tok", cmail_oauth: "st" });
  jar = applySetCookies(jar, ["cmail_oauth=; Path=/api/auth/oauth; Max-Age=0", "cmail_session=; Path=/; Max-Age=0"]);
  assert.deepEqual(jar, {});
});
test("cookies parse", () => assert.deepEqual(parseCookies("a=1; __session=xyz"), { a: "1", __session: "xyz" }));
test("redirects stay on the mirror", () => {
  assert.equal(rewriteLocation("https://mail.cumuluscloud.app/inbox?x=1", "https://ru2.mail.cumuluscloud.app"), "https://ru2.mail.cumuluscloud.app/inbox?x=1");
  assert.equal(rewriteLocation("https://id.cumuluscloud.app/x", "https://ru2.mail.cumuluscloud.app"), "https://id.cumuluscloud.app/x");
});

/** Runs the mirror with a stubbed upstream and returns what it was asked to fetch. */
async function mirror(t, options) {
  const fetched = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    fetched.push({ url, size: init.body?.length ?? 0 });
    return new Response("ok");
  });
  const server = createServer((req, res) => handle(req, res, options));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { fetched, port: server.address().port };
}

/** A raw request, so the test controls the request target and the framing. */
const send = (port, { method = "GET", path = "/", headers = {}, chunks = [] }) => new Promise((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
    res.resume();
    resolve(res.statusCode);
  });
  req.on("error", reject);
  for (const chunk of chunks) req.write(chunk);
  req.end();
});

test("a body within the limit reaches Mail whole", async (t) => {
  const { fetched, port } = await mirror(t, { maxBodyBytes: 8 });
  assert.equal(await send(port, { method: "POST", path: "/api/x", chunks: ["1234", "5678"] }), 200);
  assert.deepEqual(fetched, [{ url: "https://mail.cumuluscloud.app/api/x", size: 8 }]);
});

test("an oversized body is refused and never forwarded", async (t) => {
  const { fetched, port } = await mirror(t, { maxBodyBytes: 8 });
  assert.equal(await send(port, { method: "POST", headers: { "content-length": "9" }, chunks: ["123456789"] }), 413);
  assert.equal(await send(port, { method: "POST", headers: { "transfer-encoding": "chunked" }, chunks: ["12345", "6789"] }), 413);
  assert.deepEqual(fetched, []);
});

test("a request target that is not a path is refused", async (t) => {
  const { fetched, port } = await mirror(t);
  assert.equal(await send(port, { path: "le://attacker/x", headers: { cookie: "a=1" } }), 400);
  assert.deepEqual(fetched, []);
});
