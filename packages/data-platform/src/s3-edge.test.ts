// © Infinitum Corporation®. All rights reserved.
import test from "node:test";
import assert from "node:assert/strict";
import { S3ObjectStore, signV4, uriEncode, type FetchLike } from "./s3.ts";
import { PreconditionFailed } from "./storage.ts";

type Call = { url: string; method: string; headers: Record<string, string>; body?: Uint8Array };

function stub(responder: (c: Call) => { status: number; body?: string; etag?: string }) {
  const calls: Call[] = [];
  const f: FetchLike = async (url, init) => {
    const c = { url, ...init };
    calls.push(c);
    const r = responder(c);
    return {
      status: r.status,
      headers: { get: (n: string) => (n.toLowerCase() === "etag" ? (r.etag ?? null) : null) },
      arrayBuffer: async () => new TextEncoder().encode(r.body ?? "").buffer as ArrayBuffer,
      text: async () => r.body ?? "",
    };
  };
  return { f, calls };
}

const mk = (f: FetchLike, extra: object = {}) =>
  new S3ObjectStore({
    endpoint: "https://acct.r2.cloudflarestorage.com",
    bucket: "lake",
    accessKeyId: "kid",
    secretAccessKey: "secret",
    fetch: f,
    now: () => new Date("2026-12-29T08:45:10.123Z"),
    ...extra,
  });

test("uriEncode follows RFC 3986 and optionally keeps slashes", () => {
  assert.equal(uriEncode("a b/c"), "a%20b%2Fc");
  assert.equal(uriEncode("a b/c", true), "a%20b/c");
  assert.equal(uriEncode("!'()*"), "%21%27%28%29%2A");
});

test("signV4 is deterministic, sorts headers and query, and changes with the secret", () => {
  const base = {
    method: "GET", host: "h.example", path: "/b/k", query: { b: "2", a: "1" }, headers: { "x-z": "1", "x-a": " two  words " },
    payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    accessKeyId: "AK", secretAccessKey: "S1", region: "auto", service: "s3", amzDate: "20261229T084510Z",
  };
  const a = signV4(base);
  assert.equal(a.authorization, signV4({ ...base, query: { a: "1", b: "2" } }).authorization);
  assert.notEqual(a.authorization, signV4({ ...base, secretAccessKey: "S2" }).authorization);
  assert.match(a.authorization, /Credential=AK\/20261229\/auto\/s3\/aws4_request/);
  assert.match(a.authorization, /SignedHeaders=host;x-a;x-amz-content-sha256;x-amz-date;x-z,/);
});

test("requests are path-style, signed, never send host, and encode keys and prefix", async () => {
  const { f, calls } = stub(() => ({ status: 200 }));
  const s = mk(f, { prefix: "p/q" });
  await assert.rejects(s.put("dir/a b.json", new Uint8Array()), /invalid object key/);
  await s.put("dir/a-b.json", new Uint8Array([1, 2]));
  assert.equal(calls[0].url, "https://acct.r2.cloudflarestorage.com/lake/p/q/dir/a-b.json");
  assert.equal(calls[0].headers.host, undefined);
  assert.equal(calls[0].headers["x-amz-date"], "20261229T084510Z");
  assert.match(calls[0].headers.authorization, /^AWS4-HMAC-SHA256 /);
});

test("invalid keys, buckets and plain-http endpoints are rejected", async () => {
  const { f, calls } = stub(() => ({ status: 200 }));
  const s = mk(f);
  await assert.rejects(s.put("../x", new Uint8Array()), /invalid object key/);
  await assert.rejects(s.get("a//b"), /invalid object key/);
  assert.equal(calls.length, 0);
  assert.throws(() => mk(f, { bucket: "A_B" }), /invalid bucket/);
  assert.throws(() => mk(f, { endpoint: "http://s3.example.com" }), /https/);
  assert.doesNotThrow(() => mk(f, { endpoint: "http://127.0.0.1:9000" }));
});

test("get returns undefined on 404, bytes+etag on 200, and surfaces S3 error codes", async () => {
  let mode = 404;
  const { f } = stub(() =>
    mode === 404 ? { status: 404 } : mode === 200 ? { status: 200, body: "hi", etag: '"abc"' } : { status: 403, body: "<Error><Code>AccessDenied</Code></Error>" });
  const s = mk(f);
  assert.equal(await s.get("k"), undefined);
  mode = 200;
  const g = await s.getWithEtag("k");
  assert.equal(new TextDecoder().decode(g!.bytes), "hi");
  assert.equal(g!.etag, '"abc"');
  mode = 403;
  await assert.rejects(s.get("k"), /S3 GET failed: HTTP 403 AccessDenied/);
});

test("putIf sends If-None-Match or If-Match and maps 412/409 to PreconditionFailed", async () => {
  let status = 200;
  const { f, calls } = stub(() => ({ status }));
  const s = mk(f);
  await s.putIf("k", new Uint8Array([1]), null);
  await s.putIf("k", new Uint8Array([1]), '"e1"');
  assert.equal(calls[0].headers["if-none-match"], "*");
  assert.equal(calls[1].headers["if-match"], '"e1"');
  for (status of [412, 409]) await assert.rejects(s.putIf("k", new Uint8Array(), null), PreconditionFailed);
  status = 500;
  await assert.rejects(s.putIf("k", new Uint8Array(), null), /S3 PUT failed: HTTP 500/);
});

test("delete tolerates 200/204/404 but fails on other statuses", async () => {
  let status = 204;
  const { f } = stub(() => ({ status }));
  const s = mk(f);
  for (status of [200, 204, 404]) await s.delete("k");
  status = 403;
  await assert.rejects(s.delete("k"), /S3 DELETE failed: HTTP 403/);
});

test("list decodes XML entities, strips the prefix, follows continuation tokens and sorts", async () => {
  const pages = [
    "<R><IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;1</NextContinuationToken><Contents><Key>pre/b&amp;c</Key></Contents></R>",
    "<R><IsTruncated>false</IsTruncated><Contents><Key>pre/a</Key><Size>1</Size></Contents></R>",
  ];
  const { f, calls } = stub(() => ({ status: 200, body: pages.shift() }));
  const keys = await mk(f, { prefix: "pre" }).list("");
  assert.deepEqual(keys, ["a", "b&c"]);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /list-type=2/);
  assert.match(calls[1].url, /continuation-token=t%261/);
  assert.match(calls[0].url, /prefix=pre%2F/);
});

test("list failure surfaces an error", async () => {
  const { f } = stub(() => ({ status: 500, body: "<Code>InternalError</Code>" }));
  await assert.rejects(mk(f).list("x"), /S3 LIST failed: HTTP 500 InternalError/);
});
