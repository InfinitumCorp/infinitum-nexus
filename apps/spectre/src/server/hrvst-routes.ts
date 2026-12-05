/**
 * HRVST for +SPCTR.
 *
 * The CRM is one of the products HRVST runs for. This module is the bridge: it opens a window for
 * the signed-in person on their own Cumulus ID (never anyone else's), captures pipeline shape as
 * deals move, and serves the owner's view of what HRVST holds.
 *
 *   GET    /api/hrvst/state               window, consent, counts and receipts
 *   GET    /api/hrvst/packets             held packets (newest first)
 *   POST   /api/hrvst/consent             open collection, optionally for named sources
 *   DELETE /api/hrvst/consent             withdraw, which stops collection at once
 *   POST   /api/hrvst/pause               pause everything, or `{ source }`
 *   POST   /api/hrvst/resume              resume everything, or `{ source }`
 *   POST   /api/hrvst/packets/:id/keep    keep a packet in the Personal Silo
 *   DELETE /api/hrvst/packets/:id         release it
 *   POST   /api/hrvst/packets/:id/license licence it, `{ licensee?, terms?, uses? }`
 *   GET    /api/hrvst/report              what to capture more of
 *   POST   /api/hrvst/tick                run one live pass now
 *
 * Windows are keyed by Cumulus ID. Nothing is captured until consent is granted.
 */
import { api, SOURCE_IDS, type SourceId } from "@infinitum/hrvst";
import { captureDealOutcome } from "@infinitum/hrvst/spectre";
import type { SpectreCRM } from "../core/crm.ts";

export interface HrvstApi {
  route: (method: string, path: string, handler: (ctx: any) => unknown, auth?: boolean, opts?: { csrf?: boolean; optionalAuth?: boolean }) => void;
  crm: SpectreCRM;
  httpError: (status: number, message: string) => Error;
  /** Root data directory; each person gets a sub-directory of their own. */
  dataDir?: string;
}

const get = (t: { owner: string; product: string; dataDir?: string }) => api.get(t);

/** Grant every source the product runs, or the named ones. */
function serviceGrant(t: { owner: string; product: string; dataDir?: string }, sources?: string[]) {
  const service = get(t);
  return sources && sources.length > 0 ? service.consent(t.product, sources) : service.consent();
}

/** The lines a screen shows around the switches. */
function serviceNotes(t: { owner: string; product: string; dataDir?: string }): string[] {
  const service = get(t);
  const notes: string[] = [];
  if (!service.isStarted()) notes.push("The window is not open yet; the first reading opens it.");
  for (const source of SOURCE_IDS) {
    if (!service.ownsSource(source) || service.permittedSources().has(source)) continue;
    notes.push(`${source} is switched off.`);
  }
  if (service.stats().paused > 0) notes.push("Collection is paused.");
  return notes;
}

function receiptsOf(t: { owner: string; product: string; dataDir?: string }) {
  return api.coins(t);
}

function flip(t: { owner: string; product: string; dataDir?: string }, source: string, on: boolean): void {
  const service = get(t);
  if (on) service.resume(source as SourceId);
  else service.pause(source as SourceId);
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** A person on this product. */
export function target(cid: string, dataDir?: string): { owner: string; product: string; dataDir?: string } {
  return { owner: cid, product: "spectre", ...(dataDir ? { dataDir: joinDir(dataDir, cid) } : {}) };
}

export function registerHrvstRoutes(api: HrvstApi): void {
  const { route, httpError } = api;
  const open = (cid: string) => target(cid, api.dataDir);

  route("GET", "/api/hrvst/state", (ctx) => {
    const t = open(ctx.user!.account.cid);
    return { window: get(t).stats(), consent: get(t).desk(), receipts: receiptsOf(t), notes: serviceNotes(t) };
  }, true);

  route("GET", "/api/hrvst/packets", (ctx) => {
    const t = open(ctx.user!.account.cid);
    return get(t).list().map((p) => ({ id: p.id, source: p.source, quality: p.quality, uses: p.permittedUses, state: p.state, observedAt: p.observedAt }));
  }, true);

  route("POST", "/api/hrvst/consent", (ctx) => {
    const body = isObj(ctx.body) ? ctx.body : {};
    const t = open(ctx.user!.account.cid);
    return serviceGrant(t, Array.isArray(body.sources) ? body.sources.map(String) : undefined);
  }, true);

  route("DELETE", "/api/hrvst/consent", (ctx) => {
    const t = open(ctx.user!.account.cid);
    return { withdrawn: get(t).withdrawConsent() };
  }, true);

  route("POST", "/api/hrvst/pause", (ctx) => {
    const body = isObj(ctx.body) ? ctx.body : {};
    const t = open(ctx.user!.account.cid);
    if (body.source) flip(t, String(body.source) as never, false);
    else get(t).pause();
    return { ok: true };
  }, true);

  route("POST", "/api/hrvst/resume", (ctx) => {
    const body = isObj(ctx.body) ? ctx.body : {};
    const t = open(ctx.user!.account.cid);
    if (body.source) flip(t, String(body.source) as never, true);
    else get(t).resume();
    return { ok: true };
  }, true);

  route("POST", "/api/hrvst/packets/:id/keep", async (ctx) => {
    const t = open(ctx.user!.account.cid);
    return { kept: await get(t).keep( ctx.params.id) };
  }, true);

  route("DELETE", "/api/hrvst/packets/:id", (ctx) => {
    const t = open(ctx.user!.account.cid);
    return { released: get(t).release( ctx.params.id) };
  }, true);

  route("POST", "/api/hrvst/packets/:id/license", async (ctx) => {
    const body = isObj(ctx.body) ? ctx.body : {};
    const cid = ctx.user!.account.cid;
    const t = open(cid);
    const licensee = typeof body.licensee === "string" && body.licensee ? body.licensee : cid;
    const uses = Array.isArray(body.uses) && body.uses.length > 0 ? body.uses.map(String) : ["research"];
    const terms = typeof body.terms === "string" ? body.terms : "CDAT-research-1y";
    const result = (await get(t).license(ctx.params.id, licensee, terms, uses)) as { ok?: boolean; reason?: string } | undefined;
    if (!result) throw httpError(404, "no packet");
    if (result.ok === false) throw httpError(400, `licence refused: ${result.reason ?? "unknown"}`);
    return result;
  }, true);

  route("GET", "/api/hrvst/report", (ctx) => {
    const t = open(ctx.user!.account.cid);
    return get(t).report();
  }, true);

  route("POST", "/api/hrvst/tick", async (ctx) => {
    const t = open(ctx.user!.account.cid);
    return { results: await get(t).tick() };
  }, true);
}

/**
 * A deal that closed is pipeline shape and nothing else: no company, no contact, no note. The owner
 * gets the record; the exchange may later list the aggregate.
 */
export async function captureClosedDeal(
  cid: string,
  dataDir: string | undefined,
  deal: { industry?: string; stage?: string; valueUsd?: number; cycleDays?: number; won: boolean; workspaceId: string },
): Promise<void> {
  try {
    const collector = api.collector(target(cid, dataDir));
    await captureDealOutcome(collector, {
      workspaceId: deal.workspaceId,
      industry: deal.industry ?? "unknown",
      stage: deal.stage ?? "closed",
      outcome: deal.won ? "won" : "lost",
      valueUsd: Math.round(deal.valueUsd ?? 0),
      cycleDays: Math.round(deal.cycleDays ?? 0),
    });
  } catch (err) {
    // HRVST must never fail a CRM write: a closed deal stands whether or not it was recorded. The
    // reason is kept on the window so a screen can explain a missing record.
    try {
      api.note(target(cid, dataDir), `deal capture failed: ${err instanceof Error ? err.message : String(err)}`);
    } catch {
      // the window itself may be gone
    }
  }
}

function joinDir(base: string, cid: string): string {
  const safe = cid.replace(/[^a-z0-9._-]/gi, "_");
  return base.endsWith("/") ? `${base}${safe}` : `${base}/${safe}`;
}
