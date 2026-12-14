/**
 * Request handling for the Data Exchange API.
 *
 * GET /health and GET /datasets (the public catalogue) are open. Every other route
 * needs `Authorization: Bearer <apiToken>`, and stays closed when no token is set.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ConsentRequiredError, saleCents, type DataExchange, type ProductId } from "@infinitum/data-exchange";

export const MAX_BODY_BYTES = 64 * 1024;

const PRODUCTS: Record<ProductId, true> = {
  cumulus: true, scalus: true, spectre: true, architect: true, veil: true,
  fabric: true, aether: true, metatron: true, hrvst: true, eidetic: true,
  firm: true, firmament: true, tokens: true, eon: true, other: true,
};

const PRIVACY_LEVELS = ["anonymized", "pseudonymized", "aggregated"] as const;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

/** Compares digests so the check takes the same time whatever the guess looks like. */
function bearerMatches(header: string | undefined, token: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${token}`));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Keep draining so the 413 can be delivered, but hold nothing.
        chunks.length = 0;
        reject(new HttpError(413, "request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

async function readObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function text(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") throw new HttpError(400, `${field} must be a non-empty string`);
  return value;
}

function amount(body: Record<string, unknown>, field: string): number {
  const value = body[field];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new HttpError(400, `${field} must be a non-negative number`);
  }
  return value;
}

function datasetInput(body: Record<string, unknown>): Parameters<DataExchange["packageDataset"]>[0] {
  const product = text(body, "product");
  if (!Object.hasOwn(PRODUCTS, product)) throw new HttpError(400, "unknown product");
  const privacyLevel = PRIVACY_LEVELS.find((level) => level === body.privacyLevel);
  if (!privacyLevel) throw new HttpError(400, `privacyLevel must be one of ${PRIVACY_LEVELS.join(", ")}`);
  const scopes = body.scopes;
  if (!Array.isArray(scopes) || !scopes.every((s): s is string => typeof s === "string")) {
    throw new HttpError(400, "scopes must be an array of strings");
  }
  return {
    cid: text(body, "cid"),
    product: product as ProductId,
    title: text(body, "title"),
    description: text(body, "description"),
    schema: text(body, "schema"),
    sizeEstimate: amount(body, "sizeEstimate"),
    privacyLevel,
    licenseTerms: text(body, "licenseTerms"),
    priceUsd: amount(body, "priceUsd"),
    scopes,
  };
}

function segment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, "malformed path");
  }
}

export interface HandlerOptions {
  dx: DataExchange;
  /** Shared secret for the private routes. Unset or blank keeps them closed. */
  apiToken?: string;
}

export function createHandler({ dx, apiToken }: HandlerOptions) {
  const token = apiToken?.trim();

  async function route(req: IncomingMessage, res: ServerResponse) {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && pathname === "/health") return send(res, 200, { ok: true, service: "data-exchange" });
    if (req.method === "GET" && pathname === "/datasets") return send(res, 200, dx.listForSale());

    if (!token) return send(res, 503, { error: "DATA_EXCHANGE_API_TOKEN is not set" });
    if (!bearerMatches(req.headers.authorization, token)) {
      res.setHeader("WWW-Authenticate", "Bearer");
      return send(res, 401, { error: "unauthorized" });
    }

    if (req.method === "POST" && pathname === "/datasets") {
      const result = await dx.packageDataset(datasetInput(await readObject(req)));
      dx.catalog.updateStatus(result.dataset.id, "listed");
      await dx.flush();
      return send(res, 200, result);
    }

    if (req.method === "POST" && pathname === "/sell") {
      const body = await readObject(req);
      const address = body.licenseeAddress;
      if (address !== undefined && (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address))) {
        throw new HttpError(400, "licenseeAddress must be a 0x address");
      }
      const datasetId = text(body, "datasetId");
      const buyerId = text(body, "buyerId");
      const amountUsd = amount(body, "amountUsd");
      if (saleCents(amountUsd) === null) throw new HttpError(400, "amountUsd must be at least one cent and countable in whole cents");
      const sale = await dx.sell(datasetId, buyerId, amountUsd, address);
      if (!sale) return send(res, 404, { error: "not found or not listed" });
      const cdat = sale.cdatTokenId ? dx.cdat.get(sale.cdatTokenId) : undefined;
      return send(res, 200, {
        sale,
        cdat: cdat ?? null,
        calldata: cdat ? dx.mintCalldata(cdat.tokenId) ?? null : null,
      });
    }

    if (req.method === "GET" && pathname === "/sales") return send(res, 200, dx.marketplace.listSales());
    if (req.method === "GET" && pathname === "/cdat") return send(res, 200, dx.cdat.list());

    if (req.method === "GET" && pathname.startsWith("/cdat/")) {
      const tokenId = segment(pathname.slice("/cdat/".length));
      const cdat = dx.cdat.get(tokenId);
      if (!cdat) return send(res, 404, { error: "not found" });
      return send(res, 200, {
        token: cdat,
        active: dx.cdat.isActive(tokenId),
        mint: dx.cdat.mintIntent(cdat),
        calldata: dx.mintCalldata(tokenId) ?? null,
      });
    }

    if (req.method === "POST" && pathname.startsWith("/payouts/") && pathname.endsWith("/settle")) {
      const payout = await dx.settlePayout(segment(pathname.slice("/payouts/".length, -"/settle".length)));
      if (!payout) return send(res, 404, { error: "nothing to settle" });
      return send(res, 200, payout);
    }

    if (req.method === "GET" && pathname.startsWith("/payouts/")) {
      const cid = segment(pathname.split("/")[2] ?? "");
      return send(res, 200, {
        cid,
        pendingUsd: dx.revshare.pendingForCid(cid),
        payouts: dx.revshare.listPayouts(cid),
      });
    }

    send(res, 404, { error: "not found" });
  }

  return async function handle(req: IncomingMessage, res: ServerResponse) {
    try {
      await route(req, res);
    } catch (err) {
      if (err instanceof ConsentRequiredError) return send(res, 403, { error: err.code });
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      // Internal messages can carry file paths, so they go to the log and not to the caller.
      console.error("data-exchange request failed", err);
      send(res, 500, { error: "internal error" });
    }
  };
}
