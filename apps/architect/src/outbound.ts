/**
 * Guard rails for requests an Architect Score sends out.
 * A Score's URL or path is untrusted: it must not reach this host, the private network or cloud
 * metadata, and it must not be able to swap the configured Spectre host for another one.
 */
import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

export class BlockedTargetError extends Error {
  override name = "BlockedTargetError";
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const READ_METHODS = new Set(["GET", "HEAD"]);
const MAX_RESPONSE_BYTES = 8 * 1024;
const TIMEOUT_MS = 15_000;

export function parseMethod(value: unknown): string {
  const method = String(value ?? "GET").toUpperCase();
  if (!METHODS.has(method)) throw new BlockedTargetError("Unsupported HTTP method");
  return method;
}

/** A rehearsal may read, but must not send anything that changes state. */
export function skipForDryRun(input: Record<string, unknown>, method: string): boolean {
  return Boolean(input._dryRun) && !READ_METHODS.has(method);
}

const blocked4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked4.addSubnet(net, prefix, "ipv4");

// IPv6 is allow-listed: global unicast only, minus the tunnel and documentation ranges inside it.
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const blocked6 = new BlockList();
for (const [net, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  blocked6.addSubnet(net, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked4.check(address, "ipv4");
  if (family === 6) return global6.check(address, "ipv6") && !blocked6.check(address, "ipv6");
  return false;
}

export interface OutboundRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
}

/**
 * One HTTP(S) request to a public address. The address check runs inside the connection's own DNS
 * lookup, so a name cannot resolve differently between check and connect. Redirects are not followed.
 */
export function guardedRequest(
  req: OutboundRequest,
  allowed: (address: string) => boolean = isPublicAddress,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      throw new BlockedTargetError("Invalid URL");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new BlockedTargetError("Only http and https URLs are allowed");
    if (url.username || url.password) throw new BlockedTargetError("Credentials in URLs are not allowed");
    const refused = () => new BlockedTargetError("Target is not a public address");
    // An IP literal never reaches the lookup hook, so check it here.
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && !allowed(literal)) throw refused();

    const guardedLookup: LookupFunction = (hostname, options, callback) => {
      lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err, "", 4);
        if (!addresses.length || !addresses.every((a) => allowed(a.address))) return callback(refused(), "", 4);
        if (options.all) return callback(null, addresses);
        callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    };

    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const headers = { ...req.headers, ...(req.body === undefined ? {} : { "content-length": String(Buffer.byteLength(req.body)) }) };
    const out = send(url, { method: req.method, headers, agent: false, lookup: guardedLookup, signal: AbortSignal.timeout(TIMEOUT_MS) }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const done = () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
      res.on("data", (chunk: Buffer) => {
        chunks.push(chunk.subarray(0, MAX_RESPONSE_BYTES - size));
        size += chunk.length;
        if (size >= MAX_RESPONSE_BYTES) {
          done();
          res.destroy();
        }
      });
      res.on("end", done);
      res.on("error", reject);
    });
    out.on("error", reject);
    out.end(req.body);
  });
}

/** `base` + `path`, refusing any path that would leave the base origin. */
export function sameOriginUrl(base: string, path: string): string {
  if (!path.startsWith("/")) throw new BlockedTargetError("Path must start with /");
  const url = new URL(`${base.replace(/\/+$/, "")}${path}`);
  if (url.origin !== new URL(base).origin) throw new BlockedTargetError("Path must stay on the configured host");
  return url.href;
}
