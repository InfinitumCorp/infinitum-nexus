// © Infinitum Corporation®. All rights reserved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { S3ObjectStore, signV4, uriEncode, type FetchLike } from "./s3.ts";
import { PreconditionFailed } from "./storage.ts";

type Call = { url: string; init: Parameters<FetchLike>[1] };
function fake(responses: Array<{ status: number; body?: string; etag?: string }>) {
  const calls: Call[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift() ?? { status: 500 };
    const body = r.body ?? "";
    return {
      status: r.status,
      headers: { get: (n: string) => (n.toLowerCase() === "etag" ? (r.etag ?? null) : null) },
      arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer,
      text: async () => body,
    };
  };
  return { calls, f };
}
const mk = (f: FetchLike, prefix?: string) =>
  new S3ObjectStore({
    endpoint: "https://acct.r2.example.com",
    bucket: "lake",
    accessKeyId: "AKID",
    secretAccessKey: "SECRET",
    fetch: f,
    now: () => new Date("2026-01-02T03:04:05.678Z"),
    ...(prefix ? { prefix } : {}),
  });

test("uriEncode follows RFC 3986 and optionally keeps slashes", () => {
  assert.equal(uriEncode("a b/c*(')!"), "a%20b%2Fc%2A%28%27%29%21");
  assert.equal(uriEncode("a b/c", true), "a%20b/c");
});

test("signV4 is deterministic and sensitive to the secret", () => {
  const base = {
    method: "GET", host: "h", path: "/b/k", query: { b: "2", a: "1" }, headers: {}, payloadHash: "0".repeat(64),
    accessKeyId: "AKID", secretAccessKey: "s1", region: "auto", service: "s3", amzDate: "20260102T030405Z",
  };
  const a = signV4(base);
  assert.equal(a.authorization, signV4(base).authorization);
  assert.notEqual(a.authorization, signV4({ ...base, secretAccessKey: "s2" }).authorization);
  assert.match(a.authorization, /Credential=AKID\/20260102\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
});

test("constructor rejects insecure endpoints and bad bucket names", () => {
  const f = fake([]).f;
  assert.throws(() => new S3ObjectStore({ endpoint: "http://example.com", bucket: "lake", accessKeyId: "a", secretAccessKey: "b", fetch: f }), /https/);
  assert.doesNotThrow(() => new S3ObjectStore({ endpoint: "http://localhost:9000", bucket: "lake", accessKeyId: "a", secretAccessKey: "b", fetch: f }));
  assert.throws(() => new S3ObjectStore({ endpoint: "https://x.example.com", bucket: "Bad_Bucket", accessKeyId: "a", secretAccessKey: "b", fetch: f }), /bucket/);
});

test("get returns bytes+etag, undefined on 404, throws on other errors", async () => {
  const { f, calls } = fake([{ status: 200, body: "hi", etag: '"e1"' }, { status: 404 }, { status: 403, body: "<Code>AccessDenied</Code>" }]);
  const s = mk(f, "pre");
  const got = await s.getWithEtag("a/b+c.json");
  assert.equal(new TextDecoder().decode(got!.bytes), "hi");
  assert.equal(got!.etag, '"e1"');
  assert.equal(calls[0].url, "https://acct.r2.example.com/lake/pre/a/b%2Bc.json");
  assert.ok(calls[0].init.headers.authorization.startsWith("AWS4-HMAC-SHA256"));
  assert.equal("host" in calls[0].init.headers, false);
  assert.equal(await s.get("missing"), undefined);
  await assert.rejects(s.get("x"), /HTTP 403 AccessDenied/);
});

test("putIf sends If-None-Match/If-Match and maps 412/409 to PreconditionFailed", async () => {
  const { f, calls } = fake([{ status: 200 }, { status: 200 }, { status: 412 }, { status: 409 }, { status: 500 }]);
  const s = mk(f);
  await s.putIf("k", new Uint8Array([1]), null);
  await s.putIf("k", new Uint8Array([1]), '"e"');
  assert.equal(calls[0].init.headers["if-none-match"], "*");
  assert.equal(calls[1].init.headers["if-match"], '"e"');
  await assert.rejects(s.putIf("k", new Uint8Array([1]), '"e"'), PreconditionFailed);
  await assert.rejects(s.putIf("k", new Uint8Array([1]), null), PreconditionFailed);
  await assert.rejects(s.putIf("k", new Uint8Array([1]), null), /HTTP 500/);
});

test("delete tolerates 404 but not server errors", async () => {
  const { f } = fake([{ status: 204 }, { status: 404 }, { status: 500 }]);
  const s = mk(f);
  await s.delete("a");
  await s.delete("a");
  await assert.rejects(s.delete("a"), /DELETE failed/);
});

test("list paginates, strips the store prefix, decodes XML and sorts", async () => {
  const page1 = "<R><IsTruncated>true</IsTruncated><NextContinuationToken>tok&amp;1</NextContinuationToken>" +
    "<Contents><Key>pre/b&amp;c.json</Key></Contents></R>";
  const page2 = "<R><IsTruncated>false</IsTruncated><Contents><Key>pre/a.json</Key></Contents></R>";
  const { f, calls } = fake([{ status: 200, body: page1 }, { status: 200, body: page2 }]);
  const keys = await mk(f, "pre").list("");
  assert.deepEqual(keys, ["a.json", "b&c.json"]);
  assert.match(calls[0].url, /prefix=pre%2F/);
  assert.match(calls[1].url, /continuation-token=tok%261/);
});
