import { UI_ASSETS } from "./ui-assets.generated.ts";
import { hrvstUsageEndpoint, labyrinthPageCsp } from "./usage.ts";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface LabyrinthUIOptions {
  /**
   * HRVST usage endpoint (https://<hrvst host>/v1/usage). Defaults to HRVST_USAGE_ENDPOINT from the
   * environment. Unset: the page collects nothing and its CSP allows no other origin.
   */
  hrvstUsageEndpoint?: string;
}

let warned = false;
function configuredEndpoint(options: LabyrinthUIOptions): string | undefined {
  const raw = options.hrvstUsageEndpoint ?? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HRVST_USAGE_ENDPOINT;
  try { return hrvstUsageEndpoint(raw); }
  catch (error) {
    // A bad value turns collection off; the workspace itself keeps working.
    if (!warned) { warned = true; console.warn(`Labyrinth: ${(error as Error).message}; HRVST usage collection is off.`); }
    return undefined;
  }
}

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Public shell only. All private data is fetched through the host's CID-authenticated API. */
export async function serveNodeLabyrinthUI(req: IncomingMessage, res: ServerResponse, product: "spectre" | "cumulus-mail" = "spectre", options: LabyrinthUIOptions = {}): Promise<void> {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const assets: Record<string, [keyof typeof UI_ASSETS, string]> = {
    "/labyrinth": ["index.html", "text/html; charset=utf-8"],
    "/labyrinth/": ["index.html", "text/html; charset=utf-8"],
    "/labyrinth/assets/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/labyrinth/assets/style.css": ["style.css", "text/css; charset=utf-8"],
    "/labyrinth/assets/hrvst-usage.js": ["hrvst-usage.js", "text/javascript; charset=utf-8"],
  };
  const endpoint = configuredEndpoint(options);
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-robots-tag", "noindex, nofollow");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
  res.setHeader("content-security-policy", labyrinthPageCsp(endpoint));
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { allow: "GET, HEAD" }); res.end(); return; }
  const asset = assets[path];
  if (!asset) { res.writeHead(404); res.end(); return; }
  try {
    let text = UI_ASSETS[asset[0]];
    if (asset[0] === "index.html") {
      text = text.replace('data-product="spectre"', `data-product="${product}"`);
      if (endpoint) text = text.replace("</head>", `<meta name="hrvst-usage-endpoint" content="${escapeAttribute(endpoint)}"></head>`);
    }
    const bytes = Buffer.from(text, "utf8");
    res.writeHead(200, { "content-type": asset[1], "content-length": bytes.length });
    res.end(req.method === "HEAD" ? undefined : bytes);
  } catch { res.writeHead(500); res.end("Labyrinth UI unavailable"); }
}
