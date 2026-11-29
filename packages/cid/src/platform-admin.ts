/**
 * Permanent Infinitum platform administrator.
 *
 * William Aaron Turner's Cumulus://ID is the mailbox william@cumuluscloud.app
 * (username william). He typed Willaim@Cumulusmail.app; the local-part typo is
 * not an identity. william@cumulusmail.app is only an alias of the same person.
 * cumulusmail.app is not a mail domain this issuer issues.
 *
 * The rule is this file. Token minting reads it on every sign-in. There is no
 * role column, no environment variable, and no settings screen that can clear
 * it. Deleting an account row does not delete the rule: the next account that
 * holds this mailbox receives the claim again.
 */

/** Canonical live mailbox. Cumulus Mail addresses are @cumuluscloud.app. */
export const PLATFORM_ADMIN_EMAIL = "william@cumuluscloud.app";

/**
 * Same person, unregistered domain. Accepted on a token or a stored mailbox.
 * Issued tokens always name PLATFORM_ADMIN_EMAIL.
 */
export const PLATFORM_ADMIN_EMAIL_ALIAS = "william@cumulusmail.app";

/** Local-part of the mailbox. Sign-up may choose it. Automatic names may not. */
export const PLATFORM_ADMIN_USERNAME = "william";

/** ID token and userinfo claim. Boolean true, never the string "true". */
export const PLATFORM_ADMIN_CLAIM = "platform_admin";

const ADMIN_EMAILS = new Set([PLATFORM_ADMIN_EMAIL, PLATFORM_ADMIN_EMAIL_ALIAS]);

/** True for the canonical mailbox and the cumulusmail.app alias. Case-insensitive. */
export function isPlatformAdminEmail(email: string | null | undefined): boolean {
  if (typeof email !== "string") return false;
  return ADMIN_EMAILS.has(email.trim().toLowerCase());
}

/**
 * True when this account is the platform admin mailbox.
 * Both the username and the mailbox must match, so copying the address onto
 * another username, or linking it as a social email, does not grant the role.
 */
export function isPermanentPlatformAdmin(account: { username?: string | null; mailAddress?: string | null }): boolean {
  if (typeof account.username !== "string" || account.username.trim().toLowerCase() !== PLATFORM_ADMIN_USERNAME) return false;
  return isPlatformAdminEmail(account.mailAddress);
}

/** Claims to merge into an access token and an ID token. Empty for everyone else. */
export function permanentPlatformAdminClaims(account: { username?: string | null; mailAddress?: string | null }): { platform_admin: true } | Record<string, never> {
  if (!isPermanentPlatformAdmin(account)) return {};
  return { platform_admin: true };
}

/**
 * True when a verified Cumulus://ID token names the permanent platform admin.
 * Call this only on claims whose signature, issuer, audience and expiry have
 * already been checked. This function does not verify a signature.
 */
export function claimsArePermanentPlatformAdmin(claims: { platform_admin?: unknown; email?: unknown; email_verified?: unknown } | null | undefined): boolean {
  if (!claims || typeof claims !== "object") return false;
  if (claims.platform_admin !== true) return false;
  if (claims.email_verified !== true) return false;
  return isPlatformAdminEmail(typeof claims.email === "string" ? claims.email : undefined);
}

/** Social and organization SSO pick a username. They must not take this one. */
export function isPlatformAdminLocalPart(username: string): boolean {
  return username.trim().toLowerCase() === PLATFORM_ADMIN_USERNAME;
}
