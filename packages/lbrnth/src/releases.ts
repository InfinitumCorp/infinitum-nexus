import { LabyrinthError } from "./model.ts";

/**
 * Releases (item 6): a named, immutable-per-tag note on an existing tag, with downloadable assets. One release per tag.
 * Asset bytes live in the repository's content-addressed objects, so the org byte budget and encryption apply.
 * An asset is limited to 1 MiB so that its base64 body fits the 2 MiB request limit.
 */
export const RELEASES_PER_REPOSITORY = 200;
export const RELEASE_ASSETS_PER_RELEASE = 25;
export const RELEASE_ASSET_MAX_BYTES = 1024 * 1024;
export const RELEASE_NAME_MAX_CHARS = 200;
export const RELEASE_BODY_MAX_CHARS = 20000;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface StoredAsset { id: string; name: string; size: number; sha256: string; object: string; uploadedAt: string }
export interface StoredRelease {
  id: string; tag: string; name: string; body: string; prerelease: boolean;
  createdBy: string; createdAt: string; updatedAt: string; assets: StoredAsset[];
}

function invalid(message: string): never {
  throw new LabyrinthError("invalid", message);
}

export function validReleaseText(name: unknown, body: unknown): { name: string; body: string } {
  if (typeof name !== "string" || !name.trim() || name.length > RELEASE_NAME_MAX_CHARS) invalid(`A release name is 1 to ${RELEASE_NAME_MAX_CHARS} characters`);
  if (typeof body !== "string" || body.length > RELEASE_BODY_MAX_CHARS) invalid(`Release notes are at most ${RELEASE_BODY_MAX_CHARS} characters`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(name + body)) invalid("Release text cannot contain control characters");
  return { name: name.trim(), body };
}

export function validAssetName(name: unknown): string {
  if (typeof name !== "string" || !ASSET_NAME.test(name)) invalid("Asset names use letters, digits, '.', '_' and '-', and are 128 characters at most");
  return name;
}

/** Decodes a canonical base64 asset body and enforces the size ceiling. */
export function decodeAssetContent(content: unknown): Uint8Array {
  if (typeof content !== "string" || content.length === 0 || !BASE64.test(content)) invalid("Asset content must be canonical base64");
  const bytes = Buffer.from(content, "base64");
  if (bytes.length === 0) invalid("Asset content is empty");
  if (bytes.length > RELEASE_ASSET_MAX_BYTES) invalid(`An asset is at most ${RELEASE_ASSET_MAX_BYTES} bytes`);
  return new Uint8Array(bytes);
}

export function releaseSummary(release: StoredRelease) {
  return {
    id: release.id, tag: release.tag, name: release.name, body: release.body, prerelease: release.prerelease,
    createdBy: release.createdBy, createdAt: release.createdAt, updatedAt: release.updatedAt,
    assets: release.assets.map(a => ({ id: a.id, name: a.name, size: a.size, sha256: a.sha256, uploadedAt: a.uploadedAt })),
  };
}
