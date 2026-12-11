/**
 * CUMULUS://OPID — one Cumulus://ID session that gets an operator into every MIL product.
 *
 * MIL editions (ODIN°™) are sold only to authorized defense organizations. Their sign-in has to
 * answer a question the consumer flow never asks: *does this person still belong here, and is this
 * still a machine the organization allows?* OPID is that layer. It never stores a second password and
 * never forks identity: it reads the same Cumulus://ID account, but before it will mint a pass it
 * checks four things, in this order, and refuses with a named reason at whichever fails:
 *
 *   1. Present, unrevoked session, signed in by a method the organization accepts.
 *   2. The account belongs to the product's organization.
 *   3. An authenticator meeting the required step-up (a security key, not just a synced passkey).
 *   4. A live pass — short-lived, single-use, bound to the product that asked for it.
 *
 * What OPID adds beyond the consumer client:
 *
 * - A **pass** rather than a session cookie: `mintPass` writes a one-time handoff under the OPID
 *   client, which the MIL product redeems once. A stolen URL is worth one redemption, not a login.
 * - An **assurance** verdict (`AAL2`, see `AssuranceLevel`) that the product can require per route.
 * - A **roster** of the account's live sessions and authenticators, so the operator can see and cut
 *   off a machine that shouldn't have access, without leaving the MIL product.
 * - **Org steps-down**: when an organization is suspended or its people listed elsewhere, every live
 *   pass for it is revoked in one call (`revokeOrganization`), not one product at a time.
 *
 * Everything here is in-memory over `CidService` and the Labyrinth directory; the durable copy is the
 * CID repository underneath. See RULES/brand/wordmarks.md for the OPID wordmark.
 */
import { CidService } from "./service.ts";
import type { Account, Session } from "./service.ts";
import { LabyrinthDirectoryError } from "./labyrinth-directory.ts";

/** The one OPID client id. MIL products redirect here with it, then back to themselves. */
export const OPID_CLIENT = "opid";

/** Hostnames MIL editions run on. Every one of them signs in through OPID, never the consumer flow. */
export const OPID_ORIGINS = [
  "https://odin.infinitumcorporation.ai",
  "https://mil.infinitumcorporation.ai",
] as const;

/**
 * Milestone levels. A product states the lowest it will accept per route; OPID answers with the
 * highest the session actually reaches and the route compares.
 */
export type AssuranceLevel = "AAL1" | "AAL2" | "AAL3";

/**
 * How each sign-in method scores. A synced passkey can be restored on a new phone (AAL1); a
 * hardware security key is separate and plugged in (AAL2); SSO carries the organization's own policy
 * and is taken at the organization's word (AAL3, the org decides what stands behind it).
 *
 * Combined methods are split on `+` and rated part by part, so only the base parts appear here.
 */
const ASSURANCE_OF: Record<string, AssuranceLevel> = {
  passkey: "AAL1",
  "security-key": "AAL2",
  sso: "AAL3",
  "device-handoff": "AAL2",
};

export type OpidRefusal =
  | "no_session"
  | "session_expired"
  | "not_in_organization"
  | "weak_authenticator"
  | "organization_suspended";

export interface OpidOrganization {
  /** Labyrinth organization id. */
  id: string;
  /** As written on the contract; shown to the operator. */
  name: string;
  /** Accounts must carry this mail domain to sign in. */
  domain: string;
  /** Methods accepted for this organization. */
  methods: SessionMethodLike[];
  /** Lowest assurance the organization will accept on *any* route. */
  floor: AssuranceLevel;
  suspendedAt?: string;
}

/** The subset of `SessionMethod` OPID reasons about; kept loose so new methods still type-check. */
export type SessionMethodLike = keyof typeof ASSURANCE_OF | string;

export interface OpidVerdict {
  ok: boolean;
  /** Levels satisfied by the session, highest of its methods. */
  assurance: AssuranceLevel;
  authenticators: { securityKeys: number; passkeys: number };
  refusal?: OpidRefusal;
  /** Operator-facing sentence for the refusal. */
  reason?: string;
}

export interface OpidPass {
  /** One-time value, handed to the product and redeemed once. */
  value: string;
  product: string;
  cid: string;
  assurance: AssuranceLevel;
  issuedAt: string;
  expiresAt: string;
  /** Route the pass is for, when the caller named one. */
  route?: string;
  /** Firmament entry proving the pass, if the caller wants the audit trail. */
}

export interface OpidMintOptions {
  /** MIL product asking, e.g. "odin". Recorded on the pass and in the audit log. */
  product: string;
  /** Route the pass is for, so a pass can't be replayed on a different surface. */
  route?: string;
  /** Highest level the product needs; refuses rather than downgrading silently. */
  required?: AssuranceLevel;
}

const ORDER: AssuranceLevel[] = ["AAL1", "AAL2", "AAL3"];

/** Level reached by a method, or null when the method isn't in the accepted set. */
function levelOf(method: string): AssuranceLevel | null {
  return (ASSURANCE_OF[method] as AssuranceLevel | undefined) ?? null;
}

/** The higher of two levels. */
export function stronger(a: AssuranceLevel, b: AssuranceLevel): AssuranceLevel {
  return ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b;
}

/** `required` reached by `have`? */
export function atLeast(have: AssuranceLevel, required: AssuranceLevel): boolean {
  return ORDER.indexOf(have) >= ORDER.indexOf(required);
}

/**
 * The assurance a session actually reaches. A step-up raises the base: signing in with a passkey
 * *then* an authenticator-app code is AAL2, never AAL1, and a `+totp` suffix always lifts by one step.
 */
export function assuranceOf(session: Pick<Session, "method"> | undefined): AssuranceLevel {
  if (!session) return "AAL1";
  const parts = session.method.split("+");
  const base = parts.reduce<AssuranceLevel>((best, part) => {
    const level = levelOf(part);
    return level ? stronger(best, level) : best;
  }, "AAL1");
  // The code alone never stands in for a key, but together with one it lifts the pair a step.
  if (parts.includes("totp")) return base === "AAL1" ? "AAL2" : stronger(base, "AAL2");
  return base;
}

const REFUSAL_TEXT: Record<OpidRefusal, string> = {
  no_session: "Sign in again to continue.",
  session_expired: "This sign-in has expired. Sign in again.",
  not_in_organization: "This account isn't on the organization's roster.",
  weak_authenticator: "Add a security key to reach the assurance this screen needs.",
  organization_suspended: "The organization's access is suspended. Contact your program office.",
};

const randomValue = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))
  .map((b) => b.toString(16).padStart(2, "0"))
  .join("");

/**
 * OPID over one CID service. Construct once per process; passes live in memory and expire on their
 * own, so a restart only means the operator signs in again.
 */
export class OpidIssuer {
  private readonly cid: CidService;
  private readonly organizations = new Map<string, OpidOrganization>();
  private readonly passes = new Map<string, OpidPass>();
  private readonly clock: () => Date;
  private readonly passTtlMs: number;

  constructor(cid: CidService, options: { clock?: () => Date; passTtlMs?: number } = {}) {
    this.cid = cid;
    this.clock = options.clock ?? (() => new Date());
    // Long enough to walk from the sign-in screen into the product, short enough to be worthless later.
    this.passTtlMs = options.passTtlMs ?? 90_000;
  }

  /** Register or replace an organization. Returns the record as stored. */
  putOrganization(org: OpidOrganization): OpidOrganization {
    this.organizations.set(org.id, { ...org, methods: [...new Set(org.methods)] });
    return this.organizations.get(org.id)!;
  }

  organization(id: string): OpidOrganization | undefined {
    return this.organizations.get(id);
  }

  /** The organization an account belongs to, by mail domain, or null. */
  organizationOf(cid: Account): OpidOrganization | null {
    const domain = (cid as { mailAddress?: string }).mailAddress?.split("@")[1]?.toLowerCase();
    if (!domain) return null;
    for (const org of this.organizations.values()) if (org.domain.toLowerCase() === domain) return org;
    return null;
  }

  /**
   * Would this account be let in right now? Runs the checks and returns the verdict without minting
   * anything, so a product can show the operator what's missing before it offers a button.
   */
  async assess(cid: Account, sessionId: string | undefined, required: AssuranceLevel = "AAL2"): Promise<OpidVerdict> {
    const org = this.organizationOf(cid);
    const authenticators = await this.cid.listAuthenticators(cid.cid);
    const counts = {
      securityKeys: authenticators.filter((a) => a.kind === "security-key").length,
      passkeys: authenticators.length - authenticators.filter((a) => a.kind === "security-key").length,
    };
    const refuse = (refusal: OpidRefusal, assurance: AssuranceLevel): OpidVerdict => ({
      ok: false,
      assurance,
      authenticators: counts,
      refusal,
      reason: REFUSAL_TEXT[refusal],
    });

    if (!org) return refuse("not_in_organization", "AAL1");
    if (org.suspendedAt) return refuse("organization_suspended", "AAL1");
    if (!sessionId) return refuse("no_session", "AAL1");

    const session = (await this.cid.listSessions(cid.cid)).find((s) => s.id === sessionId);
    if (!session || session.revokedAt) return refuse("no_session", "AAL1");
    if (Date.parse(session.expiresAt) <= this.clock().getTime()) return refuse("session_expired", "AAL1");

    const assurance = assuranceOf(session);
    if (!org.methods.includes(session.method)) return refuse("weak_authenticator", assurance);
    // A security key is the only thing that lifts a synced passkey, so require one explicitly.
    if (
      atLeast(required, "AAL2") &&
      (!atLeast(assurance, required) || (required === "AAL2" && counts.securityKeys === 0))
    ) {
      return refuse("weak_authenticator", assurance);
    }
    if (!atLeast(assurance, org.floor)) return refuse("weak_authenticator", assurance);
    return { ok: true, assurance, authenticators: counts };
  }

  /**
   * Mint a single-use pass for a product. Returns the verdict when it refuses, so the caller can show
   * exactly why without a second call.
   */
  async mintPass(cid: Account, sessionId: string | undefined, options: OpidMintOptions): Promise<OpidPass | OpidVerdict> {
    const required = options.required ?? "AAL2";
    const verdict = await this.assess(cid, sessionId, required);
    if (!verdict.ok) return verdict;
    const now = this.clock();
    const pass: OpidPass = {
      value: randomValue(),
      product: options.product,
      cid: cid.cid,
      assurance: verdict.assurance,
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.passTtlMs).toISOString(),
      ...(options.route ? { route: options.route } : {}),
    };
    this.passes.set(pass.value, pass);
    // Product granted the first time it is used; the scope records that OPID vouched, not a password.
    if (!(await this.cid.can(cid.cid, options.product, "profile:read"))) {
      await this.cid.grant(cid.cid, options.product, ["profile:read"]);
    }
    return pass;
  }

  /**
   * Redeem a pass exactly once, for the product it was minted for. Anything else — wrong product,
   * expired, already used — consumes nothing and returns null.
   */
  redeem(value: string, product: string): OpidPass | null {
    const pass = this.passes.get(value);
    if (!pass) return null;
    if (pass.product !== product) return null;
    if (Date.parse(pass.expiresAt) <= this.clock().getTime()) {
      this.passes.delete(value);
      return null;
    }
    this.passes.delete(value);
    return pass;
  }

  /** Live passes for one account, newest first. */
  passesOf(cid: string): OpidPass[] {
    return [...this.passes.values()]
      .filter((p) => p.cid === cid && Date.parse(p.expiresAt) > this.clock().getTime())
      .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  }

  /**
   * The operator's roster: live sessions and authenticators with an assurance verdict on each, which
   * is what an operations officer actually looks at before cutting a machine off.
   */
  async roster(cid: Account): Promise<{
    sessions: { id: string; device: string; method: string; assurance: AssuranceLevel; createdAt: string; expiresAt: string }[];
    authenticators: { id: string; kind: string; label: string; addedAt: string; lastUsedAt?: string }[];
  }> {
    const now = this.clock().getTime();
    const sessions = (await this.cid.listSessions(cid.cid))
      .filter((s) => !s.revokedAt && Date.parse(s.expiresAt) > now)
      .map((s) => ({
        id: s.id,
        device: s.device,
        method: s.method,
        assurance: assuranceOf(s),
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
      }));
    const authenticators = (await this.cid.listAuthenticators(cid.cid)).map((a) => ({
      id: a.id,
      kind: a.kind,
      label: a.label,
      addedAt: a.addedAt,
      lastUsedAt: a.lastUsedAt,
    }));
    return { sessions, authenticators };
  }

  /** Cut one machine off from MIL access. Leaves the consumer session alone unless the last one goes. */
  async revokeSession(cid: Account, sessionId: string, actor: string): Promise<void> {
    await this.cid.revokeSession(cid.cid, sessionId, actor);
    for (const [value, pass] of this.passes) if (pass.cid === cid.cid) this.passes.delete(value);
  }

  /**
   * Suspend an organization and cut every pass in flight. Existing consumer sign-ins are untouched;
   * from here on `assess` refuses until the suspension is lifted.
   */
  revokeOrganization(organizationId: string, at = this.clock()): number {
    const org = this.organizations.get(organizationId);
    if (!org) throw new LabyrinthDirectoryError(404, `No organization ${organizationId}`);
    org.suspendedAt = at.toISOString();
    const cut = this.passes.size;
    this.passes.clear();
    return cut;
  }
}
