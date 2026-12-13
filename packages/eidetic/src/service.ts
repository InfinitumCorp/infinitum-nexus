/**
 * ei·det·ic identity-intelligence scaffold.
 * Authorized, lawful use only. No biometrics in this scaffold.
 */
export interface IdentityMatch {
  subject: string;
  confidence: number;
  source: string;
}

export class EideticService {
  async match(_query: string): Promise<IdentityMatch[]> {
    // Scaffold: returns empty. Production would query authorized sources.
    return [];
  }

  async recordConsent(subject: string, purpose: string): Promise<{ ok: true }> {
    if (!subject.trim() || !purpose.trim()) throw new Error("consent needs a subject and a purpose");
    return { ok: true };
  }
}

/**
 * Military identity answers are not released until a person has consented and reviewed them.
 * This scaffold still returns no biometric match.
 */
export function releaseMilitaryMatch(input: { consent: boolean; reviewer: string }): IdentityMatch[] {
  if (!input.consent) throw new Error("consent required");
  if (!input.reviewer.trim()) throw new Error("human review required");
  return [];
}
