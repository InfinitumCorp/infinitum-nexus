/**
 * SLUG vehicle state machine.
 * Mission start and route changes wait for an operator. Loss of link holds,
 * then returns along the already approved home leg. E-stop latches.
 */
import { createHash } from "node:crypto";
import { legInsidePolygon, type Point, type Polygon } from "@infinitum/autonomy/geo.ts";
import { evaluate } from "@infinitum/autonomy/interlock.ts";
import { checkMission } from "@infinitum/autonomy/mission.ts";

/** Same cruise speed as `ENVELOPES.SLUG` in `@infinitum/autonomy`. */
const CRUISE_MS = 2.5;
import { createVehicleFilter, navHealth, navigationMargins, predict, type VehicleFilter } from "@infinitum/nav";
import { lossOfLink } from "./comms.ts";
import type { GroundMission } from "./missions.ts";
import { AuditLog, geofenceStatus, releaseCasevac, speedLimitMs, Watchdog } from "./safety.ts";

export const VEHICLE_STATES = [
  "idle",
  "mission-loaded",
  "en-route",
  "holding",
  "loading",
  "unloading",
  "returning",
  "e-stop",
  "fault",
] as const;

export type VehicleState = (typeof VEHICLE_STATES)[number];
export type ApprovalAction = "mission-start" | "route-change";

export interface TickInput {
  dtS: number;
  nowMs: number;
  linkSilentS: number;
  battery: number;
  drift?: { x: number; y: number };
}

export function hashRoute(points: readonly Point[]): string {
  const body = JSON.stringify(points.map((point) => [Math.round(point.x * 1000) / 1000, Math.round(point.y * 1000) / 1000]));
  return createHash("sha256").update(body).digest("hex");
}

export class SlugVehicle {
  readonly callsign: string;
  state: VehicleState = "idle";
  mission: GroundMission | null = null;
  position: Point = { x: 0, y: 0 };
  speedMs = 0;
  /** 95% horizontal position error from the vehicle-state filter, metres. */
  navSigma95M = 0;
  /** Raised once that error passes the configured threshold. */
  navState: "nominal" | "degraded" = "nominal";
  /** Lost-link standoff after uncertainty is added, metres. */
  holdMarginM = 0;
  readonly audit = new AuditLog();
  private leg = 0;
  private picked = false;
  private approvedHash: string | null = null;
  private pending: Point[] | null = null;
  private personnel: Point[] = [];
  private readonly watchdog: Watchdog;
  private readonly holdAfterS: number;
  private readonly returnAfterS: number;
  private readonly personnelRadiusM: number;
  private readonly nearSpeedMs: number;
  private readonly lostLinkHoldMarginM: number;
  private filter: VehicleFilter;

  constructor(
    callsign: string,
    options: { holdAfterS?: number; returnAfterS?: number; watchdogMs?: number; personnelRadiusM?: number; nearSpeedMs?: number; degradedSigma95M?: number; lostLinkHoldMarginM?: number } = {},
  ) {
    this.callsign = callsign;
    this.holdAfterS = options.holdAfterS ?? 5;
    this.returnAfterS = options.returnAfterS ?? 15;
    if (!(this.returnAfterS > this.holdAfterS)) throw new Error("return timer must be after the hold timer");
    this.watchdog = new Watchdog(options.watchdogMs ?? 10_000);
    this.personnelRadiusM = options.personnelRadiusM ?? 8;
    this.nearSpeedMs = options.nearSpeedMs ?? 0.5;
    this.lostLinkHoldMarginM = options.lostLinkHoldMarginM ?? 0;
    if (!Number.isFinite(this.lostLinkHoldMarginM) || this.lostLinkHoldMarginM < 0) throw new Error("invalid hold margin");
    this.filter = createVehicleFilter({
      axes: 2,
      heading: false,
      position: [0, 0],
      positionVariance: 0.25,
      velocityVariance: 0.25,
      processNoise: 0.02,
      degradedSigma95M: options.degradedSigma95M ?? 25,
    });
    this.publishNav();
  }

  loadMission(mission: GroundMission): void {
    if (this.state !== "idle" && this.state !== "mission-loaded") throw new Error("vehicle is not idle");
    const report = checkMission({
      id: mission.id,
      platform: "SLUG",
      home: mission.home,
      waypoints: mission.waypoints,
      fence: mission.fence,
      noGo: mission.noGo,
      batteryAtLaunch: 1,
    });
    if (!report.ok) throw new Error(report.issues.map((issue) => issue.detail).join(" "));
    if (!mission.needsApproval) throw new Error("mission is missing the approval gate");
    this.mission = mission;
    this.position = { ...mission.home };
    this.leg = 0;
    this.picked = false;
    this.approvedHash = null;
    this.pending = null;
    this.speedMs = 0;
    if (this.state === "mission-loaded") {
      this.audit.record({ atMs: 0, callsign: this.callsign, from: this.state, to: this.state, reason: "mission replaced" });
    } else {
      this.transition("mission-loaded", "mission loaded");
    }
  }

  approve(operatorId: string, action: ApprovalAction): void {
    this.requireOperator(operatorId);
    if (!this.mission) throw new Error("no mission is loaded");
    if (action === "mission-start") {
      if (this.state !== "mission-loaded") throw new Error("mission start is not waiting");
      this.approvedHash = hashRoute(this.mission.waypoints);
      this.transition("en-route", "mission start approved", operatorId);
      return;
    }
    if (this.state !== "holding" || !this.pending) throw new Error("no route change is waiting");
    const report = checkMission({
      id: this.mission.id,
      platform: "SLUG",
      home: this.mission.home,
      waypoints: this.pending,
      fence: this.mission.fence,
      noGo: this.mission.noGo,
    });
    if (!report.ok) throw new Error(report.issues.map((issue) => issue.detail).join(" "));
    this.mission = { ...this.mission, waypoints: this.pending.map((point) => ({ ...point })) };
    this.approvedHash = hashRoute(this.mission.waypoints);
    this.pending = null;
    this.leg = 0;
    this.transition("en-route", "route change approved", operatorId);
  }

  proposeRoute(waypoints: readonly Point[]): void {
    if (!this.mission || (this.state !== "en-route" && this.state !== "holding" && this.state !== "mission-loaded")) {
      throw new Error("route change is not available");
    }
    const report = checkMission({
      id: this.mission.id,
      platform: "SLUG",
      home: this.mission.home,
      waypoints: [...waypoints],
      fence: this.mission.fence,
      noGo: this.mission.noGo,
    });
    if (!report.ok) throw new Error(report.issues.map((issue) => issue.detail).join(" "));
    this.pending = waypoints.map((point) => ({ ...point }));
    if (this.state !== "holding") this.transition("holding", "route change waiting for approval");
    else this.audit.record({ atMs: 0, callsign: this.callsign, from: "holding", to: "holding", reason: "route change waiting for approval" });
  }

  estop(operatorId: string): void {
    this.requireOperator(operatorId);
    this.speedMs = 0;
    this.pending = null;
    if (this.state !== "e-stop") this.transition("e-stop", "operator e-stop", operatorId);
  }

  clearEstop(operatorId: string): void {
    this.requireOperator(operatorId);
    if (this.state !== "e-stop") throw new Error("e-stop is not latched");
    this.mission = null;
    this.approvedHash = null;
    this.pending = null;
    this.transition("idle", "e-stop cleared", operatorId);
  }

  acknowledgeFault(operatorId: string): void {
    this.requireOperator(operatorId);
    if (this.state !== "fault") throw new Error("vehicle is not faulted");
    this.mission = null;
    this.approvedHash = null;
    this.pending = null;
    this.transition("idle", "fault acknowledged", operatorId);
  }

  setPersonnel(people: readonly Point[]): void {
    this.personnel = people.map((person) => ({ x: person.x, y: person.y }));
  }

  releaseHandoff(first: string, second: string): void {
    if (this.mission?.kind !== "casevac" || !this.mission.casevac || this.state !== "unloading" || !this.picked) {
      throw new Error("not at a CASEVAC handoff");
    }
    const decision = releaseCasevac([{ operatorId: first }, { operatorId: second }]);
    if (!decision.ok) throw new Error(decision.reason);
    this.mission.casevac.released = true;
    this.audit.record({ atMs: 0, callsign: this.callsign, from: this.state, to: this.state, reason: "CASEVAC handoff released", operatorId: `${first}+${second}` });
  }

  finishCargo(): void {
    if (!this.mission || (this.state !== "loading" && this.state !== "unloading")) throw new Error("not handling cargo");
    if (this.state === "loading") {
      this.picked = true;
      this.leg += 1;
      this.transition("en-route", "pickup complete");
      return;
    }
    if (this.mission.kind === "casevac" && this.picked && !this.mission.casevac?.released) {
      throw new Error("CASEVAC handoff release needs two distinct operators");
    }
    this.leg += 1;
    if (this.leg >= this.mission.waypoints.length) this.transition("returning", "cargo complete");
    else this.transition("en-route", "cargo complete");
  }

  logObservation(note: string, at: string): void {
    if (this.mission?.kind !== "recon" || !this.mission.recon) throw new Error("not a recon mission");
    if (this.state === "e-stop" || this.state === "fault" || this.state === "idle") throw new Error("vehicle cannot log");
    if (!note || note.length > 280) throw new Error("observation note is invalid");
    this.mission.recon.observations.push({ at, note, x: this.position.x, y: this.position.y });
  }

  /**
   * One step toward the weakest peer, staying inside the fence.
   * Refused while the link is not healthy: lost link does not retask the relay.
   */
  stationKeep(peers: readonly { x: number; y: number; quality: number }[], linkSilentS: number): void {
    if (this.mission?.kind !== "relay") throw new Error("not a relay mission");
    if (this.state !== "holding" && this.state !== "en-route") throw new Error("relay is not station-keeping");
    if (lossOfLink(linkSilentS, this.holdAfterS, this.returnAfterS) !== "continue") {
      throw new Error("lost link: station keeping is not allowed");
    }
    const weak = [...peers].sort((a, b) => a.quality - b.quality)[0];
    if (!weak) return;
    const mid = { x: (this.position.x + weak.x) / 2, y: (this.position.y + weak.y) / 2 };
    const dx = mid.x - this.position.x;
    const dy = mid.y - this.position.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 1e-6) return;
    const step = Math.min(1, distance);
    const next = { x: this.position.x + (dx / distance) * step, y: this.position.y + (dy / distance) * step };
    if (!legInsidePolygon(this.position, next, this.mission.fence)) return;
    this.position = next;
  }

  tick(input: TickInput): void {
    if (!(input.dtS > 0) || input.dtS > 5) throw new Error("tick dt is out of range");
    const x0 = this.position.x;
    const y0 = this.position.y;
    try {
      this.tickBody(input);
    } finally {
      this.observeMotion(this.position.x - x0, this.position.y - y0, input.dtS);
    }
  }

  private publishNav(): void {
    const health = navHealth(this.filter);
    this.navSigma95M = health.sigma95M;
    this.navState = health.navState;
  }

  /** Odometry of the step the state machine just took. Covariance grows; the pose stays the kinematic one. */
  private observeMotion(dx: number, dy: number, dtS: number): void {
    this.filter = predict(this.filter, { dt: dtS, odometry: [dx, dy] });
    this.publishNav();
  }

  private tickBody(input: TickInput): void {
    if (this.watchdog.kick(input.nowMs) === "expired" && this.state !== "e-stop") {
      this.speedMs = 0;
      this.transition("fault", "watchdog");
    }
    if (input.drift && this.state !== "e-stop" && this.state !== "fault") {
      if (Math.hypot(input.drift.x, input.drift.y) > 50) throw new Error("position jump is too large");
      this.position = { x: this.position.x + input.drift.x, y: this.position.y + input.drift.y };
    }
    if (this.state === "e-stop" || this.state === "fault" || this.state === "idle" || this.state === "mission-loaded") {
      this.speedMs = 0;
      return;
    }
    const link = lossOfLink(input.linkSilentS, this.holdAfterS, this.returnAfterS);
    const margins = navigationMargins(this.navSigma95M, { holdMarginM: link === "continue" ? 0 : this.lostLinkHoldMarginM });
    this.holdMarginM = link === "continue" ? this.lostLinkHoldMarginM : margins.holdMarginM;
    if (link === "return") {
      this.pending = null;
      if (this.state !== "returning") this.transition("returning", "link lost");
    } else if (link === "hold" && (this.state === "en-route" || this.state === "returning")) {
      this.transition("holding", "link lost");
    }
    if (this.mission) {
      const decision = evaluate("SLUG", {
        position: this.position,
        battery: input.battery,
        linkSilentS: 0,
        positionSigma95M: this.navSigma95M,
      }, {
        fence: this.mission.fence,
        home: this.mission.home,
        holdAfterS: this.holdAfterS,
        returnAfterS: this.returnAfterS,
        holdMarginM: link === "continue" ? 0 : this.lostLinkHoldMarginM,
      });
      if (decision.action === "hold" && (this.state === "en-route" || this.state === "returning")) {
        this.transition("holding", decision.reasons.join("; ") || "safety hold");
      } else if (decision.action === "return_to_base" && this.state !== "returning") {
        this.transition("returning", decision.reasons.join("; ") || "safety return");
      }
    }
    const fenceMargin = this.navSigma95M + (link === "continue" ? 0 : this.lostLinkHoldMarginM);
    if ((this.state === "en-route" || this.state === "returning") && this.mission && geofenceStatus(this.position, this.mission.fence, fenceMargin) === "outside") {
      if (this.state !== "returning") this.transition("returning", "outside the geofence");
    }
    if (this.navState === "degraded" && link === "continue" && this.state === "en-route") {
      this.transition("holding", "degraded navigation");
    }
    if (this.state !== "en-route" && this.state !== "returning") {
      this.speedMs = 0;
      return;
    }
    this.move(input.dtS);
  }

  private move(dtS: number): void {
    const mission = this.mission;
    if (!mission || !this.approvedHash) {
      this.speedMs = 0;
      return;
    }
    const target = this.state === "returning" ? mission.home : mission.waypoints[this.leg] ?? mission.home;
    const distance = Math.hypot(target.x - this.position.x, target.y - this.position.y);
    const speed = speedLimitMs(CRUISE_MS, this.position, this.personnel, this.personnelRadiusM, this.nearSpeedMs);
    if (distance <= 0.05) {
      this.speedMs = 0;
      this.onReach();
      return;
    }
    const step = Math.min(distance, speed * dtS);
    this.position = {
      x: this.position.x + ((target.x - this.position.x) / distance) * step,
      y: this.position.y + ((target.y - this.position.y) / distance) * step,
    };
    this.speedMs = speed;
    if (step >= distance - 1e-9) this.onReach();
  }

  private onReach(): void {
    if (this.state === "returning") {
      this.mission = null;
      this.approvedHash = null;
      this.pending = null;
      this.speedMs = 0;
      this.transition("idle", "recovered at home");
      return;
    }
    const mission = this.mission;
    if (!mission) return;
    if (mission.kind === "resupply") {
      this.transition("unloading", "at drop");
      return;
    }
    if (mission.kind === "casevac") {
      this.transition(this.picked ? "unloading" : "loading", this.picked ? "at handoff" : "at pickup");
      return;
    }
    if (mission.kind === "recon") {
      this.leg += 1;
      if (this.leg >= mission.waypoints.length) this.transition("returning", "recon route complete");
      return;
    }
    this.transition("holding", "on relay station");
  }

  private transition(to: VehicleState, reason: string, operatorId?: string): void {
    const from = this.state;
    if (from === to) return;
    this.state = to;
    if (to !== "en-route" && to !== "returning") this.speedMs = 0;
    this.audit.record({ atMs: 0, callsign: this.callsign, from, to, reason, operatorId });
  }

  private requireOperator(operatorId: string): void {
    if (!operatorId || operatorId.length > 64) throw new Error("operator id is required");
  }
}

export type Fence = Polygon;
