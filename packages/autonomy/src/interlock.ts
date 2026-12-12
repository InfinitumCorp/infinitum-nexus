/**
 * Runtime safety interlock.
 * Runs on every telemetry tick and decides what the platform must do,
 * independent of the mission plan. The most severe rule wins. Operators can
 * always command a stop; the interlock can only make the platform safer.
 */
import { ENVELOPES, type MobilePlatform } from "./platforms.ts";
import { energyToReturnWh } from "./mission.ts";
import { inside, type Point, type Polygon } from "./geo.ts";

export type InterlockAction = "continue" | "hold" | "return_to_base" | "land_now";

export interface Tick {
  position: Point;
  altM?: number;
  /** Battery 0–1. */
  battery: number;
  /** Seconds since the last packet from the operator link. */
  linkSilentS: number;
  /** 95% horizontal position error, metres. Insets the fence by this much. */
  positionSigma95M?: number;
}

export interface InterlockConfig {
  fence: Polygon;
  home: Point;
  /** Seconds of link loss before holding position. */
  holdAfterS: number;
  /** Seconds of link loss before returning home. */
  returnAfterS: number;
  /**
   * Extra metres kept clear while the link is in the hold or return window.
   * The reported hold standoff is this plus the 95% position error.
   */
  holdMarginM?: number;
}

export interface InterlockDecision {
  action: InterlockAction;
  reasons: string[];
  /** Fence inset applied this tick, metres. */
  marginM: number;
  /** Lost-link standoff, metres. Grows with position uncertainty while the link is down. */
  holdMarginM: number;
}

const SEVERITY: Record<InterlockAction, number> = { continue: 0, hold: 1, return_to_base: 2, land_now: 3 };

export function evaluate(platform: MobilePlatform, tick: Tick, cfg: InterlockConfig): InterlockDecision {
  const env = ENVELOPES[platform];
  const sigma = tick.positionSigma95M ?? 0;
  const holdBase = cfg.holdMarginM ?? 0;
  if (!Number.isFinite(sigma) || sigma < 0 || !Number.isFinite(holdBase) || holdBase < 0) {
    throw new Error("navigation margins must be non-negative finite numbers");
  }
  const linkDown = tick.linkSilentS >= cfg.holdAfterS;
  const marginM = sigma + (linkDown ? holdBase : 0);
  const holdMarginM = linkDown ? holdBase + sigma : holdBase;
  const found: { action: InterlockAction; reason: string }[] = [];

  const whLeft = tick.battery * env.batteryWh;
  const whHome = energyToReturnWh(platform, tick.position, cfg.home);
  const whHomeNoReserve = whHome - env.reserve * env.batteryWh;
  if (whLeft < whHomeNoReserve) {
    found.push({ action: env.domain === "air" ? "land_now" : "hold", reason: "Not enough battery to reach home; stopping where it is." });
  } else if (whLeft <= whHome) {
    found.push({ action: "return_to_base", reason: "Battery is at the level needed to get home with the reserve." });
  }

  if (!inside(tick.position, cfg.fence, marginM)) {
    const meanInside = inside(tick.position, cfg.fence);
    found.push({
      action: "return_to_base",
      reason: meanInside ? "Position uncertainty reaches the operating fence." : "Outside the operating fence.",
    });
  }
  if (env.domain === "air" && (tick.altM ?? 0) > env.maxAltM) {
    found.push({ action: "return_to_base", reason: `Above the ${env.maxAltM} m ceiling.` });
  }

  if (tick.linkSilentS >= cfg.returnAfterS) {
    found.push({ action: "return_to_base", reason: `Operator link silent for ${tick.linkSilentS} s.` });
  } else if (tick.linkSilentS >= cfg.holdAfterS) {
    found.push({ action: "hold", reason: `Operator link silent for ${tick.linkSilentS} s; holding.` });
  }

  if (found.length === 0) return { action: "continue", reasons: [], marginM, holdMarginM };
  const worst = found.reduce((a, b) => (SEVERITY[b.action] > SEVERITY[a.action] ? b : a));
  return { action: worst.action, reasons: found.map((f) => f.reason), marginM, holdMarginM };
}
