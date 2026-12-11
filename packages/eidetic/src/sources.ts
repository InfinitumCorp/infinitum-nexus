/**
 * Sources ei·det·ic may read.
 *
 * Identity intelligence is only allowed to be "authorized": every source names what it is, who may
 * lawfully feed it, and what class the data is. `canUse` is the check a query runs; a source that is
 * not authorized (or not switched on) contributes nothing and the result says so rather than
 * guessing.
 */
import { createHash } from "node:crypto";

export type SourceClass = "public-web" | "first-party" | "licensed-feed" | "government-open" | "military";

export interface Source {
  id: string;
  label: string;
  class: SourceClass;
  /** The lawful basis a query relies on. */
  basis: "public-record" | "owner-consent" | "licence" | "statute";
  /** What the source can resolve. */
  answers: readonly ("mail" | "domain" | "handle" | "phone")[];
  /** Summary freshness in days; older evidence scores lower. */
  stalenessDays: number;
  authorized: boolean;
  /** When the source was last refreshed; a source never refreshed counts as fresh. */
  checkedAt?: string;
}

export const SOURCES: readonly Source[] = Object.freeze([
  { id: "registry-whitepages", label: "Published registry records", class: "public-web", basis: "public-record", answers: ["domain", "mail"], stalenessDays: 180, authorized: true },
  { id: "mail-header-hashes", label: "Hashed mail headers from the owner", class: "first-party", basis: "owner-consent", answers: ["mail", "domain"], stalenessDays: 30, authorized: true },
  { id: "social-directory", label: "Open social directories", class: "public-web", basis: "public-record", answers: ["handle", "phone"], stalenessDays: 90, authorized: true },
  { id: "telecom-open", label: "Open telecom numbering data", class: "government-open", basis: "statute", answers: ["phone"], stalenessDays: 365, authorized: true },
  { id: "licensed-broker", label: "A broker feed (licensed)", class: "licensed-feed", basis: "licence", answers: ["mail", "phone", "handle"], stalenessDays: 14, authorized: false },
  { id: "mil-feed", label: "Military edition feed", class: "military", basis: "statute", answers: ["handle"], stalenessDays: 7, authorized: true },
]);

export class SourceError extends Error {
  constructor(id: string) {
    super(`Unknown ei·det·ic source: ${id}`);
    this.name = "SourceError";
  }
}

export function source(id: string): Source {
  const found = SOURCES.find((s) => s.id === id);
  if (!found) throw new SourceError(id);
  return found;
}

export function canUse(src: Source, kind: "mail" | "domain" | "handle" | "phone", now = new Date()): { ok: boolean; reason?: "unauthorized" | "wrong-kind" | "stale" } {
  if (!src.authorized) return { ok: false, reason: "unauthorized" };
  if (!src.answers.includes(kind)) return { ok: false, reason: "wrong-kind" };
  if (staleDays(src, now) > src.stalenessDays) return { ok: false, reason: "stale" };
  return { ok: true };
}

/** `checkedAt` is when the source was last refreshed; a source with no refresh yet counts as fresh. */
export interface Source {
  checkedAt?: string;
}

/** Days since the source was last refreshed. */
export function staleDays(src: Source, now: Date): number {
  if (!src.checkedAt) return 0;
  const at = Date.parse(src.checkedAt);
  if (Number.isNaN(at)) return 0;
  return Math.max(0, Math.floor((now.getTime() - at) / 86_400_000));
}

/** Toggle a source on or off. Copies, so the frozen list is never written. */
export function setAuthorized(sources: readonly Source[], id: string, authorized: boolean): Source[] {
  return sources.map((s) => (s.id === id ? { ...s, authorized } : s));
}

/** A pseudonymous subject key: ei·det·ic never stores the raw handle. */
export function subjectKey(raw: string): string {
  return `subj_${createHash("sha256").update(raw.trim().toLowerCase()).digest("hex").slice(0, 16)}`;
}
