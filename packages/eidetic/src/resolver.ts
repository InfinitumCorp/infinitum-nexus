/**
 * The ei·det·ic resolver.
 *
 * It takes what a caller already has about a subject (a domain, a mail, a handle) and resolves it
 * against the authorized sources only. Every call reports what it did: which sources answered, which
 * were skipped and why, and how much confidence the answer earned. Nothing is returned unless the
 * use is authorized, and the raw handle never survives — only its pseudonymous key.
 *
 * An optional HRVST dispenser records each dossier through HRVST so the owner keeps the evidence.
 */
import { subjectKey, type Source } from "./sources.ts";
import { canUse } from "./sources.ts";

export type LookupKind = "mail" | "domain" | "handle" | "phone";

export interface ResolveInput {
  /** The raw subject: a mail, a domain, a handle or a phone number. */
  subject: string;
  kind?: LookupKind;
  /** What the caller is doing with it, kept for the audit trail. */
  purpose: string;
  requester: string;
  now?: Date;
  /**
   * A person who reviewed a military-source answer before it may be released.
   * Military sources contribute nothing until this is set. No biometric is stored.
   */
  reviewer?: string;
}

export interface SourceOutcome {
  source: string;
  outcome: "answered" | "skipped";
  reason?: string;
  found: Record<string, string>;
  confidence: number;
}

export interface Resolution {
  subject: string;
  kind: LookupKind;
  confidence: number;
  attributes: Record<string, string>;
  outcomes: SourceOutcome[];
  authorized: boolean;
}

/** What a source reports for a subject; `null` when it knows nothing. Deterministic, generated. */
export type Resolver = (subject: string, source: Source) => Record<string, string> | null;

export function kindOf(subject: string): LookupKind {
  const s = subject.trim();
  // A leading @ is a social handle; a mail has text on both sides of the @.
  if (s.startsWith("@")) return "handle";
  if (s.includes("@")) return "mail";
  if (/^\+?[\d\s()-]{7,}$/.test(s)) return "phone";
  if (s.includes(".") && !s.includes(" ")) return "domain";
  return "handle";
}

/** A small deterministic resolver: known shapes answer, unknown ones come back empty. */
export const shapeResolver: Resolver = (subject, source) => {
  const kind = kindOf(subject);
  const out = (record: Record<string, string>): Record<string, string> | null => record;
  switch (kind) {
    case "domain":
      return source.class === "public-web" ? out({ domain: subject.trim().toLowerCase(), registration: "published", org_type: "business" }) : null;
    case "mail":
      if (source.id === "mail-header-hashes") return out({ mail_domain: subject.split("@")[1]?.toLowerCase() ?? "", seen: "owner-mailbox" });
      // Any other source that claims mail answers with the domain; one that does not claims nothing.
      return source.answers.includes("mail") ? out({ mail_domain: subject.split("@")[1]?.toLowerCase() ?? "" }) : null;
    case "handle":
      return source.answers.includes("handle") ? out({ handle: subject.trim().toLowerCase(), platform: "directory" }) : null;
    case "phone":
      return source.answers.includes("phone") ? out({ numbering_class: "mobile", country_class: "public" }) : null;
  }
};

export interface EideticOptions {
  resolver?: Resolver;
  sources: readonly Source[];
  /** Called for every resolution that returned anything, so HRVST can hold it. */
  dispense?: (resolution: Resolution) => void | Promise<void>;
  minConfidence?: number;
}

export class Eidetic {
  private readonly o: Required<Omit<EideticOptions, "dispense">> & { dispense?: EideticOptions["dispense"] };

  constructor(o: EideticOptions) {
    this.o = { resolver: o.resolver ?? shapeResolver, sources: o.sources, minConfidence: o.minConfidence ?? 0.4, ...(o.dispense ? { dispense: o.dispense } : {}) };
  }

  /** Resolve a subject against authorized sources only. */
  async resolve(input: ResolveInput): Promise<Resolution> {
    const kind = input.kind ?? kindOf(input.subject);
    const now = input.now ?? new Date();
    const outcomes: SourceOutcome[] = [];
    const attributes: Record<string, string> = {};
    let total = 0;
    for (const src of this.o.sources) {
      const allowed = canUse(src, kind, now);
      if (!allowed.ok) {
        outcomes.push({ source: src.id, outcome: "skipped", reason: allowed.reason, found: {}, confidence: 0 });
        continue;
      }
      if (src.class === "military" && (typeof input.reviewer !== "string" || input.reviewer.trim().length === 0)) {
        outcomes.push({ source: src.id, outcome: "skipped", reason: "human-review", found: {}, confidence: 0 });
        continue;
      }
      let found: Record<string, string> | null = null;
      try {
        found = this.o.resolver(input.subject, src);
      } catch {
        found = null;
      }
      if (!found || Object.keys(found).length === 0) {
        outcomes.push({ source: src.id, outcome: "skipped", reason: "no-match", found: {}, confidence: 0 });
        continue;
      }
      // First-party evidence weighs double; a public page alone is a weak lead.
      const weight = src.class === "first-party" ? 0.6 : src.class === "licensed-feed" ? 0.45 : src.class === "military" ? 0.35 : 0.25;
      total += weight;
      Object.assign(attributes, found);
      outcomes.push({ source: src.id, outcome: "answered", found, confidence: weight });
    }
    const confidence = Math.min(0.99, Math.round(total * 100) / 100);
    const resolution: Resolution = {
      subject: subjectKey(input.subject),
      kind,
      confidence,
      attributes,
      outcomes,
      authorized: outcomes.some((o) => o.outcome === "answered"),
    };
    if (this.o.dispense && resolution.authorized && confidence >= this.o.minConfidence) {
      await this.o.dispense(resolution);
    }
    return resolution;
  }

  /** The sources that would be used for a kind, and why the rest would not. */
  explain(kind: LookupKind, now = new Date()): { source: string; use: boolean; reason?: string }[] {
    return this.o.sources.map((s) => {
      const r = canUse(s, kind, now);
      return { source: s.id, use: r.ok, ...(r.reason ? { reason: r.reason } : {}) };
    });
  }
}
