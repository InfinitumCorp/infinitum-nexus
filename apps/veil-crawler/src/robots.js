/**
 * robots.txt (RFC 9309) for VEILBot. The group for "VEILBot" applies if there is one,
 * otherwise the "*" group. Longest matching rule wins; Allow wins a tie. "*" matches any
 * characters and "$" anchors the end. Crawl-delay is honoured (capped at 60 s).
 */
export const BOT_TOKEN = "veilbot";
export const MAX_ROBOTS_BYTES = 500 * 1024;

export function parseRobots(body) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const raw of String(body ?? "").slice(0, MAX_ROBOTS_BYTES).split(/\r\n|\r|\n/)) {
    const hash = raw.indexOf("#");
    const line = (hash < 0 ? raw : raw.slice(0, hash)).trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*([\s\S]*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [], delay: null }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (value === "" && key === "disallow") continue; // "Disallow:" with no path allows everything
      current.rules.push({ allow: key === "allow", path: value });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.delay = Math.min(n, 60);
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a.split("/")[0].trim() === BOT_TOKEN));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  return {
    rules: chosen.flatMap((g) => g.rules),
    delay: chosen.map((g) => g.delay).find((d) => d !== null) ?? null,
  };
}

// One spelling for rules and URLs (RFC 9309 2.2.2): escapes of unreserved characters are decoded,
// other escapes use capitals, and what a URL would have to escape is escaped. "%2F" stays apart
// from "/". The URL parser does not escape the same characters in a path as in a query.
function normalizePath(value) {
  return value.replace(/%([0-9a-fA-F]{2})|[^\x21-\x7e]+|["'<>\\^`{}]/g, (match, hex) => {
    if (hex) {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9._~-]/.test(char) ? char : match.toUpperCase();
    }
    return [...new TextEncoder().encode(match)].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("");
  });
}

// Rules come from any site on the web, so no regular expression is built from them: many "*"
// would backtrack for minutes. Taking the leftmost match of each literal part is enough.
function ruleMatches(rulePath, path) {
  const anchored = rulePath.endsWith("$"); // "$" is only an anchor at the very end; elsewhere it is literal.
  const parts = (anchored ? rulePath.slice(0, -1) : rulePath).split("*");
  if (!path.startsWith(parts[0])) return false;
  if (parts.length === 1) return !anchored || path === parts[0];
  const last = anchored ? parts.pop() : null;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return last === null || (path.length - last.length >= at && path.endsWith(last));
}

/** Whether VEILBot may fetch this path (path + query, e.g. "/a/b?c=1"). */
export function isAllowed(robots, pathAndQuery) {
  const path = normalizePath(pathAndQuery);
  let best = null;
  for (const r of robots.rules) {
    const rulePath = normalizePath(r.path); // here, not when parsing: parsed rules are cached in D1
    if (!ruleMatches(rulePath, path)) continue;
    const len = rulePath.replace(/\*/g, "").length;
    if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

/** robots.txt allowing everything (used when the file is missing: 4xx). */
export const ALLOW_ALL = Object.freeze({ rules: [], delay: null });
