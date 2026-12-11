/**
 * Collector credentials for the guard.
 *
 * A product never holds a shared secret: the service mints a one-shot key, the guard keeps only its
 * SHA-256, and every route it hands back carries that key. Keys expire with the process.
 */
import { createHash, randomBytes } from "node:crypto";

export type RouteMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface AgentRoute {
  method: RouteMethod;
  path: string;
  key: string;
}

import type { Agent } from "./agent.ts";

export type { Agent };

export interface Guard {
  create(): { key: string; routes: AgentRoute[] };
  check(key: string): boolean;
  revoke(key: string): boolean;
}

export const ROUTES: readonly { method: RouteMethod; path: string }[] = Object.freeze([
  { method: "GET", path: "/healthz" },
  { method: "POST", path: "/v1/consent" },
  { method: "POST", path: "/v1/push" },
  { method: "POST", path: "/v1/watcher" },
  { method: "POST", path: "/v1/coin" },
]);

export function createGuard(): Guard {
  const live = new Map<string, string>();

  const mint = (): string => {
    const key = randomBytes(24).toString("base64url");
    live.set(createHash("sha256").update(key).digest("hex"), key);
    return key;
  };

  return {
    create() {
      const key = mint();
      return { key, routes: ROUTES.map((r) => ({ ...r, key })) };
    },
    check(key) {
      return live.has(createHash("sha256").update(key).digest("hex"));
    },
    revoke(key) {
      return live.delete(createHash("sha256").update(key).digest("hex"));
    },

  };
}
