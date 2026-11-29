/**
 * Trigger links: a link you put in an email or text as {{link.<slug>}}. Each person gets their own
 * tracked address, so a click is known to be theirs: it is counted, can add a tag, and starts any
 * automation on "a trigger link is clicked". Then the browser goes on to the real page.
 * Without a person token (a link shared elsewhere) the click is only counted.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { SpectreCRM } from "./crm.ts";
import { SpectreError } from "./crm.ts";
import { normalizeTag } from "./contacts-plus.ts";

export interface TriggerLink {
  id: string;
  workspace: string;
  name: string;
  /** Lowercase letters and digits; used as {{link.<slug>}} and in the public address. */
  slug: string;
  url: string;
  /** Tag added to whoever clicks. */
  tag?: string;
  /** Public origin of the app when the link was made (messages are sent without a request). */
  origin: string;
  clicks: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** One per (link, person): the token in their personal address. */
export interface LinkVisit {
  id: string;
  workspace: string;
  linkId: string;
  contactId: string;
  token: string;
  clicks: number;
  firstClickAt?: string;
  lastClickAt?: string;
}

export const LINK_LIMITS = { perWorkspace: 200 };
const SLUG = /^[a-z0-9]{8}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,40}$/;

function cleanUrl(raw: unknown) {
  let u: URL;
  try { u = new URL(String(raw ?? "").trim()); } catch { throw new SpectreError("invalid", "Enter the full web address, starting with https://"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new SpectreError("invalid", "Links must be web addresses");
  return u.toString();
}

export function linkAddress(link: TriggerLink, token?: string) {
  return `${link.origin.replace(/\/$/, "")}/api/public/go/${link.slug}${token ? `?c=${token}` : ""}`;
}

export function listLinks(crm: SpectreCRM, ws: string) {
  const visits = crm.list("linkVisits", ws);
  return crm.list("triggerLinks", ws).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((l) => ({
    ...l, address: linkAddress(l), people: visits.filter((v) => v.linkId === l.id && v.clicks > 0).length,
  }));
}

export function getLink(crm: SpectreCRM, ws: string, id: string) {
  const l = crm.store.triggerLinks.get(id);
  if (!l || l.workspace !== ws) throw new SpectreError("not_found", "Link not found");
  return l;
}

export async function createLink(crm: SpectreCRM, ws: string, actor: string, raw: Record<string, unknown>, origin: string) {
  if (crm.list("triggerLinks", ws).length >= LINK_LIMITS.perWorkspace) throw new SpectreError("invalid", `A workspace can keep ${LINK_LIMITS.perWorkspace} trigger links`);
  const name = String(raw.name ?? "").trim().slice(0, 80);
  if (!name) throw new SpectreError("invalid", "Name the link");
  const url = cleanUrl(raw.url);
  const tag = raw.tag ? normalizeTag(String(raw.tag)) || undefined : undefined;
  let slug = "";
  do slug = randomBytes(8).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").padEnd(8, "0").slice(0, 8);
  while ([...crm.store.triggerLinks.values()].some((l) => l.slug === slug));
  const at = crm.now().toISOString();
  const l: TriggerLink = { id: `tl_${randomUUID()}`, workspace: ws, name, slug, url, tag, origin, clicks: 0, createdBy: actor, createdAt: at, updatedAt: at };
  crm.store.triggerLinks.set(l.id, l);
  await crm.record(actor, `link:${l.id}`, { event: "link.created", hasTag: Boolean(tag) });
  return l;
}

export async function updateLink(crm: SpectreCRM, ws: string, actor: string, id: string, raw: Record<string, unknown>) {
  const l = getLink(crm, ws, id);
  if (raw.name !== undefined) { const n = String(raw.name).trim().slice(0, 80); if (!n) throw new SpectreError("invalid", "Name the link"); l.name = n; }
  if (raw.url !== undefined) l.url = cleanUrl(raw.url);
  if (raw.tag !== undefined) { const t = raw.tag ? normalizeTag(String(raw.tag)) : ""; if (t) l.tag = t; else delete l.tag; }
  l.updatedAt = crm.now().toISOString();
  await crm.record(actor, `link:${l.id}`, { event: "link.updated" });
  return l;
}

export async function deleteLink(crm: SpectreCRM, ws: string, actor: string, id: string) {
  const l = getLink(crm, ws, id);
  crm.store.triggerLinks.delete(l.id);
  for (const v of crm.list("linkVisits", ws)) if (v.linkId === l.id) crm.store.linkVisits.delete(v.id);
  await crm.record(actor, `link:${l.id}`, { event: "link.deleted" });
}

/** Swap {{link.<slug>}} in an outgoing message for this person's tracked address. Unknown slugs are left out. */
export function fillLinks(crm: SpectreCRM, ws: string, contactId: string, text: string) {
  return text.replace(/\{\{\s*link\.([a-z0-9]+)\s*\}\}/gi, (_, slug: string) => {
    const l = crm.list("triggerLinks", ws).find((x) => x.slug === slug.toLowerCase());
    if (!l) return "";
    let v = crm.list("linkVisits", ws).find((x) => x.linkId === l.id && x.contactId === contactId);
    if (!v) {
      v = { id: `lv_${randomUUID()}`, workspace: ws, linkId: l.id, contactId, token: randomBytes(15).toString("base64url"), clicks: 0 };
      crm.store.linkVisits.set(v.id, v);
    }
    return linkAddress(l, v.token);
  });
}

/** A click on the public address. Returns where to send the browser and who clicked (if known). */
export async function clickLink(crm: SpectreCRM, slug: string, token: string | null) {
  if (!SLUG.test(slug)) throw new SpectreError("not_found", "This link doesn't exist");
  const l = [...crm.store.triggerLinks.values()].find((x) => x.slug === slug);
  if (!l) throw new SpectreError("not_found", "This link doesn't exist");
  const now = crm.now().toISOString();
  l.clicks++;
  const v = token && TOKEN.test(token) ? crm.list("linkVisits", l.workspace).find((x) => x.linkId === l.id && x.token === token) : undefined;
  const contact = v ? crm.store.contacts.get(v.contactId) : undefined;
  let first = false;
  if (v && contact && contact.workspace === l.workspace) {
    first = v.clicks === 0;
    v.clicks++;
    v.firstClickAt ??= now;
    v.lastClickAt = now;
  }
  await crm.record("cid:spectre", `link:${l.id}`, { event: "link.clicked", known: Boolean(v && contact) });
  return { url: l.url, link: l, contact: v && contact && !contact.optedOut ? contact : undefined, first };
}
