/**
 * SLUG safety layer. E-stop, geofence, personnel speed, watchdog,
 * two-person CASEVAC release, and an append-only audit log.
 * Nothing here arms a payload or authorizes engagement.
 */
import { inside, type Point, type Polygon } from "@infinitum/autonomy/geo.ts";

export interface AuditEntry {
  atMs: number;
  callsign: string;
  from: string;
  to: string;
  reason: string;
  operatorId?: string;
}

export class AuditLog {
  private readonly rows: AuditEntry[] = [];

  record(entry: AuditEntry): void {
    this.rows.push({ ...entry });
  }

  entries(): readonly AuditEntry[] {
    return this.rows.map((row) => ({ ...row }));
  }
}

export class Watchdog {
  private last: number | null = null;
  private readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    if (!(timeoutMs > 0)) throw new Error("watchdog timeout must be positive");
    this.timeoutMs = timeoutMs;
  }

  /** `expired` when the gap since the previous kick is past the timeout. */
  kick(nowMs: number): "ok" | "expired" {
    if (!Number.isFinite(nowMs)) throw new Error("watchdog time is invalid");
    if (this.last !== null && nowMs - this.last > this.timeoutMs) {
      this.last = nowMs;
      return "expired";
    }
    this.last = nowMs;
    return "ok";
  }
}

/** `marginM` is the 95% position error, plus any lost-link standoff, in metres. */
export function geofenceStatus(position: Point, fence: Polygon, marginM = 0): "inside" | "outside" {
  return inside(position, fence, marginM) ? "inside" : "outside";
}

/** Cruise speed, or the personnel cap when anyone is inside the radius. */
export function speedLimitMs(cruiseMs: number, position: Point, personnel: readonly Point[], radiusM: number, nearMs: number): number {
  if (!(cruiseMs > 0) || !(radiusM > 0) || !(nearMs >= 0)) throw new Error("invalid speed limit");
  const near = personnel.some((person) => Math.hypot(person.x - position.x, person.y - position.y) <= radiusM);
  return near ? Math.min(cruiseMs, nearMs) : cruiseMs;
}

/**
 * CASEVAC handoff release. Two distinct operators must agree.
 * One person, or the same person twice, does not release the litter.
 */
export function releaseCasevac(operators: readonly { operatorId: string }[]): { ok: true } | { ok: false; reason: string } {
  const ids = operators.map((op) => op.operatorId).filter((id) => typeof id === "string" && id.length > 0 && id.length <= 64);
  if (new Set(ids).size < 2) return { ok: false, reason: "CASEVAC handoff release needs two distinct operators" };
  return { ok: true };
}
