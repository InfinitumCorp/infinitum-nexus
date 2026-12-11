export {
  CidService,
  CidStore,
  CidError,
  isPublicKeyArmor,
  INFINITUM_APPS,
  FREE_ENTITLEMENTS,
  MAIL_DOMAIN,
  APP_ORIGINS,
  cidRedirectUri,
} from "./service.ts";
export {
  CUMULUS_DOMAIN,
  CUMULUS_ID_HOST,
  CUMULUS_CLOUD_HOST,
  CUMULUS_MAIL_HOST,
  CUMULUS_ID_ORIGIN,
  CUMULUS_CLOUD_ORIGIN,
  CUMULUS_MAIL_ORIGIN,
  CUMULUS_RP_ID,
  CUMULUS_ISSUER,
  CUMULUS_COOKIE_DOMAIN,
  CUMULUS_ORIGINS,
  readCumulusDomain,
  cookieDomainForHost,
} from "./domain.ts";
export type { CumulusDomain } from "./domain.ts";
export type { CidEvent, CidEventName } from "./service.ts";
export type { Account, Authenticator, Session, SessionMethod, LinkedIdentity, Grant, Organization, AppId, CidConfig, IssuerLogin, IssuerClaims } from "./service.ts";
export { PROVIDERS, SocialClient, appleClientSecret, socialFromEnv } from "./social.ts";
export type { SocialProviderId, SocialCredentials, SocialProfile } from "./social.ts";
export { verifyRegistration, verifyAssertion, parseAuthenticatorData, coseToKey, COSE_ALG } from "./webauthn.ts";
export type { RegistrationResponse, AssertionResponse, VerifiedCredential } from "./webauthn.ts";
export { generateTotpSecret, verifyTotp, hotp, otpauthUri, base32Encode, base32Decode } from "./totp.ts";
export { verifyIdToken } from "./oidc.ts";
export type { SsoConfig, IdTokenClaims } from "./oidc.ts";
export { loadOidcSigner, signerFromJwk, verifyOidcToken } from "./oidc-sign.ts";
export type { OidcAlg, OidcPublicJwk, OidcSigner } from "./oidc-sign.ts";
export { ID_CLIENTS, idClientFor, idClientOrigins } from "./id-clients.ts";
export type { IdClient } from "./id-clients.ts";
export {
  PLATFORM_ADMIN_EMAIL,
  PLATFORM_ADMIN_EMAIL_ALIAS,
  PLATFORM_ADMIN_USERNAME,
  PLATFORM_ADMIN_CLAIM,
  isPlatformAdminEmail,
  isPermanentPlatformAdmin,
  claimsArePermanentPlatformAdmin,
} from "./platform-admin.ts";
export { IdRawResponse, oidcDiscovery, profileOf, registerProductIdp, safeProductReturn } from "./product-idp.ts";
export type { ProductIdpHelpers } from "./product-idp.ts";
export { exportCidAccounts, CID_EXPORT_FORMAT, CID_EXPORT_VERSION } from "./account-export.ts";
export type { CidExport, CidExportAccount, CidExportAuthenticator, CidExportIdentity, CidExportGrant, CidExportOrganization } from "./account-export.ts";
export { encodeCbor, decodeCbor } from "./cbor.ts";
export { MapCidRepository } from "./repository.ts";
export type { CidRepository, OneTimeKind } from "./repository.ts";
export type { CidOneTime } from "./service.ts";
export { UpstreamIdClient, UpstreamIdError, parseUpstreamProfile, upstreamIssuerFromEnv } from "./upstream.ts";
export type { UpstreamIdConfig, UpstreamProfile } from "./upstream.ts";
export {
  CUMULUS_DOMAIN_DEFAULTS,
  MAIL_DOMAIN as CUMULUS_MAIL_DOMAIN,
  assertExactOrigin,
  cidIssuerMetadata,
  cumulusCorsHeaders,
  cumulusDomains,
  exactCorsOrigin,
} from "./domains.ts";
export type { CidIssuerMetadata, CumulusDomains } from "./domains.ts";
export { answerLabyrinthDirectory, labyrinthDirectoryKeyMatches, LabyrinthDirectoryError, LABYRINTH_SCOPES } from "./labyrinth-directory.ts";
export type { LabyrinthDirectoryIdentity, LabyrinthDirectoryOrg, LabyrinthDirectoryScope, CidTokenResolver } from "./labyrinth-directory.ts";
/** Cumulus://ID on PostgreSQL (relational-storage phase 2). Off unless a CidService is given one. */
export { PgCidRepository, PgRequestScope, migrateCid, cidSchemaSql } from "./postgres.ts";
export type { Queryable, PgPoolClient, PgCidRepositoryOptions } from "./postgres.ts";
/** Phase 3: copy the `cid` document into a repository and verify it (see backfill-cli.ts). */
export { backfillCid, checkCidStore, cidStoreFromSnapshot, cidStoreFromRepository } from "./backfill.ts";
export type { BackfillReport, CidCheck, CidCounts } from "./backfill.ts";
/** Sealing account secrets (authenticator-app seeds) at rest. */
export { secretBox, deriveCidSecretKey, cidSecretKeyFromEnv, cidSecretKeyForHost } from "./secret-box.ts";
export type { SecretBox } from "./secret-box.ts";
/** Cumulus://ID rows behind the nexus-store gateway (CUMULUS_STORE=gateway). */
export { RemoteCidRepository } from "./remote-repository.ts";
export type { CidReadOp, CidWriteOp, CidReader } from "./remote-repository.ts";

export { cidGraphFromEnv, neo4jGraph, neo4jHttpOrigin } from "./graph.ts";
export type { CidGraph } from "./graph.ts";

/** CUMULUS://OPID: MIL product sign-in, assurance levels and single-use passes (see opid.ts). */
export { OpidIssuer, OPID_CLIENT, OPID_ORIGINS, assuranceOf, atLeast, stronger } from "./opid.ts";
export type { AssuranceLevel, OpidPass, OpidOrganization, OpidRefusal, OpidVerdict, OpidMintOptions } from "./opid.ts";
