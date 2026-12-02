/**
 * HRVST usage collection for the Labyrinth workspace page.
 *
 * The page embeds HRVST's own collector (public/hrvst-usage.js, copied unchanged from the HRVST
 * repository's src/collector/hrvst-usage.js) as app "lbrnth" and sends to POST <endpoint>/events.
 * Only action names and three small properties leave the page: the product namespace, ok and the
 * HTTP status. Never repository names or ids, paths, commit messages, file content, member CIDs or
 * credentials. HRVST drops identity and location keys again on its side.
 *
 * The endpoint is the HRVST server's https://<host>/v1/usage, read from HRVST_USAGE_ENDPOINT (the
 * variable HRVST itself uses). No HRVST host is configured in this repository, so by default nothing
 * is sent: the page gets no endpoint and the collector is never started, and the CSP stays 'self'.
 */
export const LABYRINTH_HRVST_APP = "lbrnth";

/** A valid HRVST usage endpoint (https, path ending in /v1/usage), or undefined when unset. Throws on a bad value. */
export function hrvstUsageEndpoint(value: string | undefined): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("HRVST_USAGE_ENDPOINT must be an https URL ending in /v1/usage"); }
  const path = url.pathname.replace(/\/+$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !path.endsWith("/v1/usage")) {
    throw new Error("HRVST_USAGE_ENDPOINT must be an https URL ending in /v1/usage");
  }
  return `${url.origin}${path}`;
}

/** The page's Content-Security-Policy; connect-src adds the HRVST origin only when collection is configured. */
export function labyrinthPageCsp(endpoint?: string): string {
  const connect = endpoint ? `'self' ${new URL(endpoint).origin}` : "'self'";
  return `default-src 'self'; script-src 'self'; style-src 'self'; connect-src ${connect}; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
}
