import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHttpInstrument, createSpectreInstrument } from "./instruments.ts";
import { guardedRequest, isPublicAddress, sameOriginUrl } from "./outbound.ts";

let server: Server;
let base: string;
let hits: string[] = [];

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push(`${req.method} ${req.url} ${body}`.trim());
      if (req.url === "/redirect") return res.writeHead(302, { location: "/secret" }).end();
      res.end(req.url === "/big" ? "x".repeat(100_000) : "ok");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

const local = createHttpInstrument(() => true);
const http = createHttpInstrument();

test("only public addresses are allowed", () => {
  for (const a of ["127.0.0.1", "10.0.0.5", "172.16.1.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "not-an-ip"]) {
    assert.equal(isPublicAddress(a), false, a);
  }
  for (const a of ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(a), true, a);
});

test("http refuses internal targets without sending anything", async () => {
  hits = [];
  const port = new URL(base).port;
  for (const url of [`${base}/x`, `http://localhost:${port}/x`, `http://2130706433:${port}/x`, `http://[::1]:${port}/x`,
    "http://169.254.169.254/latest/meta-data", "file:///etc/hostname", "http://user:pw@example.com/", "nonsense"]) {
    await assert.rejects(http.execute({ url }, []), { name: "BlockedTargetError" }, url);
  }
  assert.deepEqual(hits, []);
});

test("http sends the request, does not follow redirects and caps the response", async () => {
  hits = [];
  const post = await local.execute({ url: `${base}/p`, method: "post", body: { a: 1 } }, []);
  assert.deepEqual(post.output, { status: 200, body: "ok" });
  const redirect = await local.execute({ url: `${base}/redirect` }, []);
  assert.equal((redirect.output as { status: number }).status, 302);
  assert.deepEqual(hits, ['POST /p {"a":1}', "GET /redirect"]);
  const big = await guardedRequest({ url: `${base}/big`, method: "GET" }, () => true);
  assert.equal(big.body.length, 8 * 1024);
});

test("http rejects unsupported methods", async () => {
  await assert.rejects(local.execute({ url: base, method: "CONNECT" }, []), { name: "BlockedTargetError" });
});

test("a rehearsal reads but never writes", async () => {
  hits = [];
  const spectre = createSpectreInstrument(base);
  for (const inst of [local, spectre]) {
    const r = await inst.execute({ url: `${base}/w`, path: "/w", method: "DELETE", _dryRun: true }, []);
    assert.equal((r.output as { dryRun: boolean }).dryRun, true);
  }
  assert.deepEqual(hits, []);
  await spectre.execute({ path: "/r", _dryRun: true }, []);
  assert.deepEqual(hits, ["GET /r"]);
});

test("a spectre path cannot change the host", async () => {
  const spectre = createSpectreInstrument(base);
  for (const path of ["@evil.example/x", ".evil.example/x", "evil"]) {
    await assert.rejects(spectre.execute({ path }, []), { name: "BlockedTargetError" }, path);
  }
  assert.equal(sameOriginUrl("http://spectre.example/api/", "/companies"), "http://spectre.example/api/companies");
  assert.equal(new URL(sameOriginUrl("http://spectre.example", "//evil.example/x")).host, "spectre.example");
});
