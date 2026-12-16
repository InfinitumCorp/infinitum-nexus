/**
 * Reads what VEILBot needs from an HTML page: title, description, language, visible text,
 * robots directives, canonical URL, links, and how many known trackers the page loads.
 * Plain string work (no DOM), so it runs the same in Workers and in tests.
 */
import { isBlockedHost } from "../../veil/lib/blocklist.js";

export const MAX_TEXT = 4000;
export const MAX_LINKS = 60;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

export function decode(s) {
  return String(s ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    const name = e.toLowerCase();
    return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : m; // not "constructor" and friends
  });
}

const tidy = (s) => s.replace(/\s+/g, " ").trim();
const squash = (s) => tidy(decode(s));

/** Attributes of one tag: lower-cased names, entities in the values decoded. */
function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

// Elements whose text and links are not page content, when they are closed.
const SKIP = new Set(["script", "style", "noscript", "template", "svg", "iframe", "head", "nav", "footer", "form", "select", "button"]);
// Elements whose content is not markup.
const RAW = new Set(["script", "style", "title"]);
const TAG_NAME = /<(\/?)([a-zA-Z][^\s/>]*)/y;

/**
 * Splits a page into opening tags and text, in one pass. Pages are hostile input of up to
 * 2 MB, so nothing here may rescan the rest of the page for every "<" (a lazy regex such as
 * <!--[\s\S]*?--> does, and takes minutes on a page of unclosed ones).
 */
function scan(src, onTag, onText) {
  const closers = new Map(); // name -> the next closing tag found, or null when there is none left
  const closing = (name, from) => {
    let hit = closers.get(name);
    if (hit === null || (hit && hit.start >= from)) return hit;
    const re = new RegExp("</" + name + "\\s*>", "gi"); // name is from SKIP or RAW only
    re.lastIndex = from;
    const m = re.exec(src);
    hit = m ? { start: m.index, end: re.lastIndex } : null;
    closers.set(name, hit);
    return hit;
  };

  let at = 0;
  let skipUntil = 0; // tags before this are still reported, their text and links are not content
  const text = (from, to) => { if (to > from && from >= skipUntil) onText(src.slice(from, to)); };

  while (at < src.length) {
    const lt = src.indexOf("<", at);
    if (lt < 0) break;
    text(at, lt);
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      if (end < 0) return; // an unclosed comment runs to the end of the page
      at = end + 3;
      continue;
    }
    TAG_NAME.lastIndex = lt;
    const m = TAG_NAME.exec(src);
    if (!m && !/^<[!?/]/.test(src.slice(lt, lt + 2))) { text(lt, lt + 1); at = lt + 1; continue; } // a literal "<"
    const gt = src.indexOf(">", lt + 1);
    if (gt < 0) return; // an unfinished tag runs to the end of the page
    at = gt + 1;
    if (!m || m[1]) continue; // closing tag, doctype or processing instruction
    const name = m[2].toLowerCase();
    const close = SKIP.has(name) || RAW.has(name) ? closing(name, at) : null;
    onTag(name, src.slice(lt + 1 + name.length, gt), lt, lt >= skipUntil, close ? src.slice(at, close.start) : null);
    if (close && SKIP.has(name) && lt >= skipUntil) skipUntil = close.end; // one opened inside a skipped element adds nothing
    if (close && RAW.has(name)) at = close.end;
  }
  text(at, src.length);
}

export function extract(html, pageUrl) {
  const src = String(html ?? "");

  // Metadata is read from <head>, or from the start of a page that has no closed one.
  let headStart = 0;
  let headEnd = 20000;
  const open = /<head\b/i.exec(src);
  if (open) {
    const re = /<\/head>/gi;
    re.lastIndex = open.index;
    if (re.exec(src)) { headStart = open.index; headEnd = re.lastIndex; }
  }

  const metas = [];
  const canonicals = [];
  const resources = []; // scripts, frames and pixels, for the tracker count
  const anchors = [];
  const hrefs = new Set();
  const chunks = [];
  let baseTag = null;
  let title = null;
  let lang;
  scan(src, (name, rest, pos, content, inner) => {
    const inHead = pos >= headStart && pos < headEnd;
    if (name === "meta") { if (inHead) metas.push(attrs(rest)); }
    else if (name === "base") { if (inHead) baseTag ??= attrs(rest); }
    else if (name === "link") { if (inHead) canonicals.push(attrs(rest)); }
    else if (name === "title") { if (inHead) title ??= inner; }
    else if (name === "html") lang ??= (attrs(rest).lang || "").match(/^[a-zA-Z-]{2,12}/)?.[0].toLowerCase();
    else if (name === "script" || name === "iframe" || name === "img") resources.push(attrs(rest).src);
    else if (name === "a" && content && anchors.length < MAX_LINKS) {
      const a = attrs(rest);
      if (a.href && !hrefs.has(a.href)) {
        hrefs.add(a.href);
        anchors.push({ href: a.href, nofollow: /\bnofollow\b/i.test(a.rel || "") });
      }
    }
  }, (t) => chunks.push(t));

  const meta = (name) => metas.find((m) => (m.name || m.property || "").toLowerCase() === name)?.content;
  const robotsMeta = metas
    .filter((m) => ["robots", "veilbot"].includes((m.name || "").toLowerCase()))
    .map((m) => (m.content || "").toLowerCase())
    .join(",");

  let base = pageUrl;
  if (baseTag?.href) { try { base = new URL(baseTag.href, pageUrl).toString(); } catch { /* keep page URL */ } }

  const canonicalTag = canonicals.find((l) => (l.rel || "").toLowerCase().split(/\s+/).includes("canonical"));
  let canonical = null;
  if (canonicalTag?.href) { try { canonical = new URL(canonicalTag.href, base).toString(); } catch { /* ignore */ } }

  // Trackers: third-party scripts, frames and pixels from hosts on VEIL's blocklist.
  const pageHost = new URL(pageUrl).hostname;
  const trackerHosts = new Set();
  for (const resource of resources) {
    try {
      const h = new URL(resource, base).hostname;
      if (h !== pageHost && isBlockedHost(h)) trackerHosts.add(h);
    } catch { /* not a URL */ }
  }

  return {
    title: (title ? squash(title) : tidy(meta("og:title") || "")).slice(0, 300),
    description: tidy(meta("description") || meta("og:description") || "").slice(0, 500),
    lang: lang ?? null,
    text: squash(chunks.join(" ")).slice(0, MAX_TEXT),
    noindex: /\b(noindex|none)\b/.test(robotsMeta),
    nofollow: /\b(nofollow|none)\b/.test(robotsMeta),
    canonical,
    base,
    links: anchors,
    trackers: trackerHosts.size,
  };
}

/** X-Robots-Tag header: applies to all bots, or to VEILBot when prefixed "veilbot:". */
export function headerRobots(value) {
  const v = String(value ?? "").toLowerCase();
  const mine = v.split(",").map((s) => s.trim()).filter((s) => !/^[a-z0-9_-]+\s*:/.test(s) || s.startsWith("veilbot:")).join(",");
  return { noindex: /\b(noindex|none)\b/.test(mine), nofollow: /\b(nofollow|none)\b/.test(mine) };
}
