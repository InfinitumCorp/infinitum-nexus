/**
 * Fleet HTTP API. Agent keys are read-only. Writes require an operator token.
 * Tokens are supplied by the host. This module has no built-in secret.
 */
import { CallsignRegistry } from "./callsign.ts";
import { casevacMission, reconMission, relayMission, resupplyMission, type GroundMission } from "./missions.ts";
import { SlugVehicle, type ApprovalAction, type TickInput } from "./vehicle.ts";
import type { Point, Polygon } from "@infinitum/autonomy/geo.ts";

export type FleetRole = "agent" | "operator";

export class Fleet {
  readonly vehicles = new Map<string, SlugVehicle>();
  readonly registry = new CallsignRegistry();

  register(serial: number): SlugVehicle {
    const callsign = this.registry.issue(serial);
    const vehicle = new SlugVehicle(callsign);
    this.vehicles.set(callsign, vehicle);
    return vehicle;
  }
}

const BANNED = ["weapon", "engage", "warhead", "arm", "target"] as const;
const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > 65_536)) throw Object.assign(new Error("too large"), { status: 413 });
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw Object.assign(new Error("unsupported media"), { status: 415 });
  }
  const text = await request.text();
  if (text.length > 65_536) throw Object.assign(new Error("too large"), { status: 413 });
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Object.assign(new Error("expected object"), { status: 400 });
  const body = parsed as Record<string, unknown>;
  if (BANNED.some((key) => key in body)) throw Object.assign(new Error("SLUG has no engagement capability"), { status: 400 });
  return body;
}

function point(value: unknown, name: string): Point {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Object.assign(new Error(`invalid ${name}`), { status: 400 });
  const row = value as Record<string, unknown>;
  if (typeof row.x !== "number" || typeof row.y !== "number") throw Object.assign(new Error(`invalid ${name}`), { status: 400 });
  return { x: row.x, y: row.y };
}

function polygon(value: unknown): Polygon {
  if (!Array.isArray(value)) throw Object.assign(new Error("invalid fence"), { status: 400 });
  return value.map((corner, index) => point(corner, `fence[${index}]`));
}

function missionFrom(body: Record<string, unknown>): GroundMission {
  const id = body.id;
  const kind = body.kind;
  if (typeof id !== "string" || typeof kind !== "string") throw Object.assign(new Error("invalid mission"), { status: 400 });
  const home = point(body.home, "home");
  const fence = polygon(body.fence);
  const noGo = body.noGo === undefined ? undefined : (body.noGo as unknown[]).map((zone) => polygon(zone));
  if (kind === "resupply") {
    return resupplyMission({
      id,
      home,
      fence,
      noGo,
      manifest: body.manifest as { sku: string; qty: number; massKg: number }[],
      drops: body.drops as { id: string; x: number; y: number }[],
    });
  }
  if (kind === "casevac") {
    return casevacMission({
      id,
      home,
      fence,
      noGo,
      litterId: String(body.litterId),
      priority: body.priority as "urgent" | "priority" | "routine",
      pickup: point(body.pickup, "pickup"),
      handoff: point(body.handoff, "handoff"),
    });
  }
  if (kind === "recon") {
    if (!Array.isArray(body.waypoints)) throw Object.assign(new Error("invalid waypoints"), { status: 400 });
    return reconMission({ id, home, fence, noGo, waypoints: body.waypoints.map((item, index) => point(item, `waypoint[${index}]`)) });
  }
  if (kind === "relay") {
    return relayMission({
      id,
      home,
      fence,
      noGo,
      station: point(body.station, "station"),
      minQuality: typeof body.minQuality === "number" ? body.minQuality : Number.NaN,
    });
  }
  throw Object.assign(new Error("unknown mission kind"), { status: 400 });
}

function summary(vehicle: SlugVehicle) {
  return {
    callsign: vehicle.callsign,
    state: vehicle.state,
    speedMs: vehicle.speedMs,
    position: vehicle.position,
    missionId: vehicle.mission?.id ?? null,
    kind: vehicle.mission?.kind ?? null,
    engagement: "none" as const,
    advisoryOnly: true as const,
  };
}

/** Fetch handler. Mount it on a host that terminates TLS. No listener is opened here. */
export function slugFleetApi(fleet: Fleet, tokens: ReadonlyMap<string, FleetRole>) {
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      const bearer = /^Bearer ([^\s]{1,128})$/.exec(request.headers.get("authorization") ?? "");
      const role = bearer ? tokens.get(bearer[1]!) ?? null : null;
      if (!role) return json({ error: "unauthorized" }, 401);
      if (request.method === "GET" && url.pathname === "/api/slug/vehicles") {
        return json({ vehicles: [...fleet.vehicles.values()].map(summary) });
      }
      if (request.method === "GET" && url.pathname === "/api/slug/audit") {
        return json({ entries: [...fleet.vehicles.values()].flatMap((vehicle) => vehicle.audit.entries()) });
      }
      const vehicleMatch = /^\/api\/slug\/vehicles\/(SLUG-\d{3})(\/.*)?$/.exec(url.pathname);
      if (request.method === "POST" && url.pathname === "/api/slug/vehicles") {
        if (role !== "operator") return json({ error: "forbidden" }, 403);
        const body = await readJson(request);
        if (typeof body.serial !== "number") return json({ error: "invalid serial" }, 400);
        try {
          const vehicle = fleet.register(body.serial);
          return json({ callsign: vehicle.callsign }, 201);
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : "conflict" }, 409);
        }
      }
      if (!vehicleMatch) return json({ error: "not_found" }, 404);
      const vehicle = fleet.vehicles.get(vehicleMatch[1]!);
      if (!vehicle) return json({ error: "not_found" }, 404);
      const rest = vehicleMatch[2] ?? "";
      if (request.method === "GET" && rest === "") return json(summary(vehicle));
      if (request.method === "GET" && rest === "/audit") return json({ entries: vehicle.audit.entries() });
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      if (role !== "operator") return json({ error: "forbidden" }, 403);
      const body = await readJson(request);
      if (rest === "/mission") {
        vehicle.loadMission(missionFrom(body));
        return json(summary(vehicle));
      }
      if (rest === "/approve") {
        vehicle.approve(String(body.operatorId ?? ""), body.action as ApprovalAction);
        return json(summary(vehicle));
      }
      if (rest === "/route") {
        if (!Array.isArray(body.waypoints)) return json({ error: "invalid waypoints" }, 400);
        vehicle.proposeRoute(body.waypoints.map((item, index) => point(item, `waypoint[${index}]`)));
        return json(summary(vehicle));
      }
      if (rest === "/estop") {
        vehicle.estop(String(body.operatorId ?? ""));
        return json(summary(vehicle));
      }
      if (rest === "/clear-estop") {
        vehicle.clearEstop(String(body.operatorId ?? ""));
        return json(summary(vehicle));
      }
      if (rest === "/ack-fault") {
        vehicle.acknowledgeFault(String(body.operatorId ?? ""));
        return json(summary(vehicle));
      }
      if (rest === "/casevac-release") {
        if (!Array.isArray(body.operators) || body.operators.length < 2) return json({ error: "two operators required" }, 400);
        vehicle.releaseHandoff(String(body.operators[0]), String(body.operators[1]));
        return json(summary(vehicle));
      }
      if (rest === "/cargo-done") {
        vehicle.finishCargo();
        return json(summary(vehicle));
      }
      if (rest === "/personnel") {
        if (!Array.isArray(body.personnel)) return json({ error: "invalid personnel" }, 400);
        vehicle.setPersonnel(body.personnel.map((item, index) => point(item, `personnel[${index}]`)));
        return json(summary(vehicle));
      }
      if (rest === "/observe") {
        vehicle.logObservation(String(body.note ?? ""), String(body.at ?? ""));
        return json({ observations: vehicle.mission?.recon?.observations ?? [] });
      }
      if (rest === "/tick") {
        const tick: TickInput = {
          dtS: Number(body.dtS),
          nowMs: Number(body.nowMs),
          linkSilentS: Number(body.linkSilentS),
          battery: Number(body.battery),
        };
        vehicle.tick(tick);
        return json(summary(vehicle));
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      const status = typeof error === "object" && error && "status" in error && typeof error.status === "number" ? error.status : 400;
      return json({ error: status === 500 ? "internal_error" : "request_denied" }, status);
    }
  };
}
