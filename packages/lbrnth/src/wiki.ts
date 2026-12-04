import { LabyrinthError } from "./model.ts";

/**
 * Pure helpers for repository wikis: slugs, titles, bodies and the revision rule. The service layer calls them
 * inside one audited write. They hold no state, so the tests can exercise them directly.
 */

export const WIKI_SLUG_MAX = 100;
export const WIKI_TITLE_MAX = 128;
export const WIKI_BODY_MAX = 262144;
export const WIKI_PAGES_PER_REPOSITORY_MAX = 500;
export const WIKI_REVISIONS_MAX = 200;

const fail = (code: LabyrinthError["code"], message: string): never => { throw new LabyrinthError(code, message); };

const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;

/**
 * A page slug is lowercase letters, digits and single hyphens, starting with a letter or digit. Slugs are the only
 * page identity, so `Home` and `home` cannot both exist, and nothing is ever a path or a file name.
 */
export function checkWikiSlug(slug: unknown): string {
  if (typeof slug !== "string" || slug.length > WIKI_SLUG_MAX || !SLUG.test(slug) || slug.includes("--") || slug.endsWith("-")) {
    fail("invalid", `Page slug must be lowercase letters, digits and single hyphens (up to ${WIKI_SLUG_MAX} characters)`);
  }
  return slug as string;
}

/** Turn a page title into the slug it would get by default. Refuses titles that leave no usable characters. */
export function slugForTitle(title: string): string {
  const slug = title.trim().toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, WIKI_SLUG_MAX).replace(/-+$/, "");
  if (!slug) fail("invalid", "Title must contain a letter or digit");
  return slug;
}

export function checkWikiTitle(title: unknown): string {
  if (typeof title !== "string" || !title.trim() || title.length > WIKI_TITLE_MAX) fail("invalid", `Title required (up to ${WIKI_TITLE_MAX} characters)`);
  if (/[\r\n\u0000]/.test(title as string)) fail("invalid", "Title cannot contain line breaks or NUL");
  return (title as string).trim();
}

export function checkWikiBody(body: unknown): string {
  if (typeof body !== "string" || body.length > WIKI_BODY_MAX) fail("invalid", `Body up to ${WIKI_BODY_MAX} characters`);
  if ((body as string).includes("\u0000")) fail("invalid", "Body cannot contain NUL");
  return body as string;
}

/** Keep only the newest revisions so one page cannot grow without bound. The current revision is always kept. */
export function trimHistory<T>(history: T[]): T[] {
  return history.length > WIKI_REVISIONS_MAX ? history.slice(history.length - WIKI_REVISIONS_MAX) : history;
}
