/**
 * Budget. Every plan has a daily allowance per capability; HRVST degrades, it does not stop.
 *
 * The free tier is a real tier: 365 location records, 30 telemetry samples, 3 live cameras and one
 * export a day. Paid raised the cap on the day it was bought and keeps the spent count.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type Plan = "free" | "pro";
export type Capability = "location" | "telemetry" | "cameras" | "exports";

export type Budget =
  | { allowed: true; used: number; limit: number; left: number }
  | { allowed: false; used: number; limit: number; left: 0; reason: "daily_limit" };

export const CAPABILITIES: readonly Capability[] = ["location", "telemetry", "cameras", "exports"];

const LIMITS: Readonly<Record<Plan, Readonly<Record<Capability, number>>>> = Object.freeze({
  free: Object.freeze({ location: 365, telemetry: 30, cameras: 3, exports: 1 }),
  pro: Object.freeze({ location: Infinity, telemetry: Infinity, cameras: Infinity, exports: Infinity }),
});

export function limitsFor(plan: Plan): Readonly<Record<Capability, number>> {
  return LIMITS[plan];
}

const DAY = 86_400_000;

export interface BudgetSnapshot {
  day: string;
  plan: Plan;
  used: Record<Capability, number>;
}

/** UTC day key, so the allowance turns over at midnight UTC. */
export function dayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export class DailyBudget {
  private plan: Plan = "free";
  private day: string;
  private used: Record<Capability, number> = { location: 0, telemetry: 0, cameras: 0, exports: 0 };

  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
    this.day = dayKey(now());
  }

  currentPlan(): Plan {
    return this.plan;
  }

  /** Upgrade or downgrade. Downgrade keeps the day's spend. */
  setPlan(plan: Plan): void {
    if (plan !== "free" && plan !== "pro") throw new Error(`Unknown plan: ${plan}`);
    this.plan = plan;
  }

  snapshot(): BudgetSnapshot {
    this.roll();
    return { day: this.day, plan: this.plan, used: { ...this.used } };
  }

  check(capability: Capability): Budget {
    return this.peek(capability);
  }

  /** Check without spending. */
  peek(capability: Capability): Budget {
    this.roll();
    const limit = LIMITS[this.plan][capability];
    const used = this.used[capability];
    if (used >= limit) return { allowed: false, used, limit, left: 0, reason: "daily_limit" };
    return { allowed: true, used, limit, left: limit === Infinity ? Infinity : limit - used };
  }

  /** Check and spend one unit. */
  spend(capability: Capability): Budget {
    const result = this.peek(capability);
    if (result.allowed) this.used[capability] += 1;
    return result;
  }

  export(): BudgetSnapshot {
    this.roll();
    return { day: this.day, plan: this.plan, used: { ...this.used } };
  }

  import(snapshot: Partial<BudgetSnapshot>): void {
    if (snapshot.plan) this.plan = snapshot.plan;
    if (snapshot.day === dayKey(this.now())) {
      this.day = snapshot.day;
      this.used = { ...this.used, ...(snapshot.used ?? {}) };
    }
  }

  private roll(): void {
    const today = dayKey(this.now());
    if (today !== this.day) {
      this.day = today;
      this.used = { location: 0, telemetry: 0, cameras: 0, exports: 0 };
    }
  }
}

/** One-line limit text for the consent and settings screens. */
export function limitText(plan: Plan): string {
  const l = LIMITS[plan];
  const show = (n: number) => (n === Infinity ? "unlimited" : String(n));
  return `${show(l.location)} locations, ${show(l.telemetry)} telemetry samples, ${show(l.cameras)} live cameras, ${show(l.exports)} exports a ${plan === "free" ? "day (free)" : "day"}`;
}

// ── signed receipts ──────────────────────────────────────────────────────────────────────────────

/**
 * Launch receipts are signed with HMAC-SHA256 under a server secret and carry an expiry, so a client
 * that records the signature cannot forge a later one.
 */
export interface Receipt {
  payload: string;
  sig: string;
}

export function signReceipt(secret: string, payload: string, issuedAt: Date, ttlMs = 120_000): Receipt {
  if (!secret) throw new Error("A receipt needs a signing secret");
  const body = JSON.stringify({ payload, exp: issuedAt.getTime() + ttlMs });
  return { payload: body, sig: createHmac("sha256", secret).update(body).digest("hex") };
}

export type ReceiptCheck = { ok: true } | { ok: false; reason: "malformed" | "signature" | "expired" };

export function verifyReceipt(secret: string, receipt: Receipt, now: Date): ReceiptCheck {
  let body: { payload?: unknown; exp?: unknown };
  try {
    body = JSON.parse(receipt.payload);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof body.payload !== "string" || typeof body.exp !== "number") return { ok: false, reason: "malformed" };
  const expect = createHmac("sha256", secret).update(receipt.payload).digest("hex");
  const a = Buffer.from(expect, "hex");
  const b = Buffer.from(receipt.sig, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "signature" };
  if (body.exp < now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true };
}
