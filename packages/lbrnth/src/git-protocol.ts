import { LabyrinthError } from "./model.ts";

/**
 * Git smart-HTTP ref advertisement (GET info/refs). Pack transfer is NOT implemented yet:
 * POST git-upload-pack and git-receive-pack are answered 501 by the host.
 *
 * Commit ids in Labyrinth are SHA-256 hex (64 chars). The advertisement therefore declares
 * `object-format=sha256` and never pretends the ids are SHA-1.
 */
export const GIT_SERVICES = ["git-upload-pack", "git-receive-pack"] as const;
export type GitService = typeof GIT_SERVICES[number];
export interface GitRef { name: string; id: string }
export interface GitRefs { head: string | null; refs: GitRef[] }

export const GIT_AGENT = "labyrinth/0.1";
const ZERO_ID = "0".repeat(64);
const ID = /^[0-9a-f]{64}$/;
const REF_NAME = /^refs\/(heads|tags)\/[A-Za-z0-9._\/-]{1,200}$/;
const MAX_PKT = 65520;
export const PKT_FLUSH = Buffer.from("0000", "ascii");

export function gitService(value: unknown): GitService {
  if (value === "git-upload-pack" || value === "git-receive-pack") return value;
  throw new LabyrinthError("invalid", "Unsupported git service");
}

/** One pkt-line: 4 hex digits of total length, then the payload. */
export function pktLine(payload: string | Buffer): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  if (body.length > MAX_PKT - 4) throw new LabyrinthError("invalid", "Git pkt-line too long");
  return Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, "0"), "ascii"), body]);
}

/** Build the info/refs body. Refs are checked here so a bad snapshot can never reach a client. */
export function gitAdvertisement(service: GitService, state: GitRefs): Buffer {
  const lines: GitRef[] = [];
  const headRef = state.head === null ? undefined : state.refs.find(r => r.name === `refs/heads/${state.head}`);
  if (headRef) lines.push({ name: "HEAD", id: headRef.id });
  for (const ref of state.refs) {
    if (!REF_NAME.test(ref.name) || ref.name.includes("..")) throw new LabyrinthError("integrity", "Invalid ref name");
    if (!ID.test(ref.id)) throw new LabyrinthError("integrity", "Invalid object id");
    lines.push(ref);
  }
  const caps = [headRef ? `symref=HEAD:refs/heads/${state.head}` : null, "object-format=sha256", `agent=${GIT_AGENT}`]
    .filter((c): c is string => c !== null).join(" ");
  const parts: Buffer[] = [pktLine(`# service=${service}\n`), PKT_FLUSH];
  if (lines.length === 0) parts.push(pktLine(`${ZERO_ID} capabilities^{}\0${caps}\n`));
  lines.forEach((ref, i) => parts.push(pktLine(`${ref.id} ${ref.name}${i === 0 ? `\0${caps}` : ""}\n`)));
  parts.push(PKT_FLUSH);
  return Buffer.concat(parts);
}

/** Git over HTTPS sends HTTP Basic (the token is the password, or the user name when no password). */
export function gitBasicToken(header: string | null): string | undefined {
  const m = header?.match(/^Basic ([A-Za-z0-9+/=]{1,2048})$/);
  if (!m) return undefined;
  const decoded = Buffer.from(m[1], "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  const user = colon < 0 ? decoded : decoded.slice(0, colon);
  const pass = colon < 0 ? "" : decoded.slice(colon + 1);
  const token = pass || user;
  return token.length > 0 && token.length <= 512 ? token : undefined;
}

export const GIT_PATH = /^\/git\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/;
