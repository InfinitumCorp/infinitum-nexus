/**
 * HTTP surface for Architect: web app, health, status and /api/perform.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { serveNodeLabyrinthProxy } from "@infinitum/lbrnth";
import type { Ledger } from "@infinitum/firmament";
import { perform } from "./executor.ts";
import { recordEvidence } from "./firmament.ts";
import { appShellCss, webHtml } from "./web.ts";
import { planScore } from "./plan.ts";
import type { Autonomy } from "./score.ts";
import { log } from "./config.ts";

export const AUTONOMY: readonly Autonomy[] = ["rehearsal", "accompaniment", "autopilot"];
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_INTENT_CHARS = 16_000;
export const DEFAULT_PERFORM_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

export interface HandlerDeps {
  ledger: Ledger;
  /** Upper bound set by the operator; a request can narrow it but never widen it. */
  allowedAutonomy?: ReadonlySet<Autonomy>;
  labyrinthEndpoint?: string;
  /** /api/perform requests per client address per minute; 0 turns the limit off. */
  performLimit?: number;
  now?: () => number;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Parses ARCHITECT_ALLOWED_AUTONOMY (comma separated). Unset means every level.
 * An unknown level is a configuration error, so the server refuses to start.
 */
export function allowedAutonomyFromEnv(value: string | undefined): Set<Autonomy> {
  if (value === undefined || value.trim() === "") return new Set(AUTONOMY);
  return new Set(
    value.split(",").map((item) => {
      const level = item.trim();
      if (!isAutonomy(level)) throw new Error(`ARCHITECT_ALLOWED_AUTONOMY: unknown level "${level}"`);
      return level;
    }),
  );
}

/** Parses ARCHITECT_RATE_LIMIT. Anything but a whole number refuses to start. */
export function performLimitFromEnv(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_PERFORM_LIMIT;
  if (!/^\d{1,6}$/.test(value.trim())) throw new Error("ARCHITECT_RATE_LIMIT: expected a whole number");
  return Number(value);
}

/**
 * Fixed window counter. All counts are dropped when the window rolls over, so
 * memory stays bounded. Returns the seconds to wait, or 0 when allowed.
 */
function rateLimiter(limit: number, now: () => number): (client: string) => number {
  const counts = new Map<string, number>();
  let windowStart = now();
  return (client) => {
    if (limit === 0) return 0;
    const time = now();
    if (time - windowStart >= RATE_WINDOW_MS) {
      counts.clear();
      windowStart = time;
    }
    const count = counts.get(client) ?? 0;
    if (count >= limit) return Math.ceil((windowStart + RATE_WINDOW_MS - time) / 1000);
    counts.set(client, count + 1);
    return 0;
  };
}

export function createHandler(deps: HandlerDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const ceiling = deps.allowedAutonomy ?? new Set(AUTONOMY);
  const throttle = rateLimiter(deps.performLimit ?? DEFAULT_PERFORM_LIMIT, deps.now ?? Date.now);

  return async (req, res) => {
    const start = Date.now();
    let path = "";
    try {
      // The base is fixed: the Host header is caller-controlled and must not be parsed.
      try {
        path = new URL(req.url ?? "/", "http://architect.local").pathname;
      } catch {
        throw new HttpError(400, "bad request");
      }
      if (path === "/api/labyrinth") {
        await serveNodeLabyrinthProxy(req, res, deps.labyrinthEndpoint, "architect");
        return;
      }
      if (path === "/health") return json(res, 200, { ok: true, service: "architect", uptime: process.uptime() });
      if (path === "/api/status") {
        return json(res, 200, { service: "architect", ledgerEntries: (await deps.ledger.entries()).length, autonomyLevels: AUTONOMY.filter((level) => ceiling.has(level)) });
      }
      if (path === "/") return text(res, "text/html; charset=utf-8", webHtml);
      if (path === "/app-shell.css") return text(res, "text/css; charset=utf-8", appShellCss);
      if (path === "/api/perform" && req.method === "POST") {
        // Keyed on the socket peer: forwarding headers are caller-controlled.
        const wait = throttle(req.socket.remoteAddress ?? "");
        if (wait > 0) {
          req.resume();
          res.setHeader("retry-after", String(wait));
          return json(res, 429, { error: "too many requests" });
        }
        const request = parsePerform(await readJson(req), ceiling);
        const score = planScore(request.intent, request.autonomy);
        const performance = await perform(score, new Set(["web:read"]), request.allowed);
        const evidenceEntry = await recordEvidence(deps.ledger, performance);
        return json(res, 200, { score, performance, evidenceHash: evidenceEntry.hash });
      }
      json(res, 404, { error: "not found" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log("error", "request failed", { path, error: message });
      if (res.headersSent) res.destroy();
      else if (err instanceof HttpError) json(res, err.status, { error: err.message });
      else json(res, 500, { error: "unavailable" });
    } finally {
      log("info", "request", { method: req.method, path, ms: Date.now() - start });
    }
  };
}

function isAutonomy(value: unknown): value is Autonomy {
  return typeof value === "string" && (AUTONOMY as readonly string[]).includes(value);
}

function parsePerform(body: unknown, ceiling: ReadonlySet<Autonomy>): { intent: string; autonomy: Autonomy; allowed: Set<Autonomy> } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "bad request");
  const record = body as Record<string, unknown>;
  const intent = typeof record.intent === "string" ? record.intent.trim() : "";
  if (!intent || intent.length > MAX_INTENT_CHARS || intent.includes("\u0000")) throw new HttpError(400, "intent is required");
  const autonomy = record.autonomy ?? "rehearsal";
  if (!isAutonomy(autonomy)) throw new HttpError(400, "autonomy is invalid");
  const requested = record.allowedAutonomy ?? AUTONOMY;
  if (!Array.isArray(requested) || requested.length > AUTONOMY.length || !requested.every(isAutonomy)) {
    throw new HttpError(400, "autonomy is invalid");
  }
  return { intent, autonomy, allowed: new Set(requested.filter((level) => ceiling.has(level))) };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  // Requiring JSON keeps cross-site "simple" form posts from running a performance.
  const type = req.headers["content-type"] ?? "";
  if (!type.toLowerCase().startsWith("application/json")) throw new HttpError(415, "unsupported content type");
  const chunks: Buffer[] = [];
  let size = 0;
  // Keep draining past the limit so the client can still read the 413.
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
    else if (size > MAX_BODY_BYTES * 16) break;
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, "payload too large");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "bad request");
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(body));
}

function text(res: ServerResponse, type: string, body: string): void {
  res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff" });
  res.end(body);
}
