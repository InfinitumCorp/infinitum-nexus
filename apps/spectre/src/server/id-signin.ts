/**
 * Which sign-in page `/` serves. A product's "Sign in with Cumulus ID" ends at
 * /realms/cumulus/protocol/openid-connect/auth, which sends a signed-out person to
 * `/?next=<that authorize URL>&for=<product>`. That request gets Cumulus://ID's own page
 * (signin.html), not the +SPCTR CRM. Spectre's own sign-in (no such `next`) is unchanged.
 */

const OIDC_PREFIX = "/realms/cumulus/protocol/openid-connect/";
/** The product-IdP authorize endpoint the Infinitum native apps use (packages/cid/src/product-idp.ts). */
const PRODUCT_AUTHORIZE = "/api/id/authorize";

/**
 * The path and query to continue to after sign-in, or null. Only a same-origin URL under the
 * OpenID Connect endpoints, or the product authorize endpoint, is accepted, so `next` cannot be used as an open redirect.
 */
export function idSigninNext(value: string | null | undefined, origin = "https://id.cumuluscloud.app"): string | null {
  if (!value || value.length > 3500) return null;
  if (/[\u0000-\u001f\\]/.test(value) || value.startsWith("//")) return null;
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  if (url.origin !== new URL(origin).origin || url.username || url.password) return null;
  if (!(url.pathname.startsWith(OIDC_PREFIX) || url.pathname === PRODUCT_AUTHORIZE) || url.pathname.includes("..")) return null;
  return url.pathname + url.search;
}

/** True when this request should get the Cumulus://ID sign-in page instead of the CRM shell. */
export function wantsIdSignin(url: URL): boolean {
  if (url.pathname !== "/") return false;
  return idSigninNext(url.searchParams.get("next"), url.origin) !== null;
}

/** The embedded file a request for this URL is answered with (the Worker's static handler). */
export function staticPathFor(url: URL): string {
  if (url.pathname !== "/") return url.pathname;
  return wantsIdSignin(url) ? "/signin.html" : "/index.html";
}
