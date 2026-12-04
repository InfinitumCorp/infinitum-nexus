import { LabyrinthError } from "./model.ts";

/**
 * Repository secrets for workflows (item 5). A secret is a name and a value that only a repository administrator
 * can write or delete. The value is stored inside the organization's encrypted snapshot and is never returned by
 * any API: listings carry names and timestamps only, and the audit log records the action and the name, never the value.
 */
export const SECRET_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,99}$/;
export const SECRET_VALUE_MAX_BYTES = 16 * 1024;
export const SECRETS_PER_REPOSITORY = 100;
/** Names that the runner reserves for itself, so a workflow cannot shadow them. */
const RESERVED_PREFIXES = ["GITHUB_", "LABYRINTH_", "LBRNTH_"];
const RESERVED_NAMES = ["CI"];

export interface StoredSecret { name: string; value: string; updatedAt: string }
export interface SecretSummary { name: string; updatedAt: string }

function invalid(message: string): never {
  throw new LabyrinthError("invalid", message);
}

export function validSecretName(name: unknown): string {
  if (typeof name !== "string" || !SECRET_NAME_PATTERN.test(name)) invalid("Secret names use A-Z, 0-9 and _, start with a letter or _, and are 100 characters at most");
  if (RESERVED_NAMES.includes(name) || RESERVED_PREFIXES.some(prefix => name.startsWith(prefix))) invalid("That secret name is reserved");
  return name;
}

export function validSecretValue(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) invalid("A secret value is required");
  if (Buffer.byteLength(value, "utf8") > SECRET_VALUE_MAX_BYTES) invalid(`A secret value is at most ${SECRET_VALUE_MAX_BYTES} bytes`);
  if (value.includes("\u0000")) invalid("A secret value cannot contain NUL");
  return value;
}

/** Adds or replaces one secret. A new name beyond the per-repository cap is refused; an existing name always fits. */
export function putSecret(list: readonly StoredSecret[] | undefined, secret: StoredSecret): StoredSecret[] {
  const current = list ?? [];
  const exists = current.some(s => s.name === secret.name);
  if (!exists && current.length >= SECRETS_PER_REPOSITORY) invalid(`A repository holds at most ${SECRETS_PER_REPOSITORY} secrets`);
  return [...current.filter(s => s.name !== secret.name), secret].sort((a, b) => a.name.localeCompare(b.name));
}

export function secretSummaries(list: readonly StoredSecret[] | undefined): SecretSummary[] {
  return (list ?? []).map(s => ({ name: s.name, updatedAt: s.updatedAt })).sort((a, b) => a.name.localeCompare(b.name));
}
