/**
 * Commit statuses (Labyrinth item 5 and 8): named pass/fail results attached to a commit, such as a CI job or
 * the code-scanning gate. Pure helpers; the service stores and reads them inside the organization's encrypted
 * snapshot, so a status never leaves its tenant.
 */
import { rollupRequiredChecks } from "./ci.ts";
import type { CheckState, CommitStatus, RollupState } from "./ci.ts";
import type { CodeScanCounts } from "./code-scanning.ts";

export const COMMIT_STATUS_STATES: readonly CheckState[] = ["pending", "success", "failure", "error"];
/** Statuses kept per repository. Older ones are dropped first, so the latest per context is what matters. */
export const COMMIT_STATUS_MAX = 500;
export const COMMIT_STATUS_DESCRIPTION_CHARS = 140;
/** Context written by the code-scanning gate when a SARIF upload is recorded for a commit. */
export const CODE_SCANNING_CONTEXT = "labyrinth/code-scanning";

const CONTEXT = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

export interface StoredCommitStatus {
  readonly commit: string;
  readonly context: string;
  readonly state: CheckState;
  readonly description: string;
  readonly at: string;
}

export class CommitStatusError extends Error {}

export function validStatusContext(context: unknown): string {
  if (typeof context !== "string" || !CONTEXT.test(context) || context.includes("//") || context.endsWith("/")) {
    throw new CommitStatusError("A status context is 1 to 100 letters, digits, '.', '_', '-' or '/', starting with a letter or digit");
  }
  return context;
}

export function validStatusState(state: unknown): CheckState {
  if (typeof state !== "string" || !(COMMIT_STATUS_STATES as readonly string[]).includes(state)) {
    throw new CommitStatusError(`A status state is one of ${COMMIT_STATUS_STATES.join(", ")}`);
  }
  return state as CheckState;
}

/** Removes control characters and trims. The text is shown as plain text, never as markup. */
export function cleanStatusDescription(description: unknown): string {
  if (description === undefined) return "";
  if (typeof description !== "string") throw new CommitStatusError("A status description must be text");
  const clean = description.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (clean.length > COMMIT_STATUS_DESCRIPTION_CHARS) throw new CommitStatusError(`A status description is at most ${COMMIT_STATUS_DESCRIPTION_CHARS} characters`);
  return clean;
}

/**
 * The code-scanning gate. Any error-level finding fails the commit; otherwise it passes, and warnings and notes
 * are reported in the description without blocking.
 */
export function codeScanStatus(counts: CodeScanCounts, total: number): { state: CheckState; description: string } {
  if (counts.error > 0) {
    return { state: "failure", description: `${counts.error} error-level finding${counts.error === 1 ? "" : "s"} of ${total}` };
  }
  const others = counts.warning + counts.note;
  return { state: "success", description: others > 0 ? `No error-level findings; ${others} warning or note` : "No error-level findings" };
}

/** The newest status per context for one commit, in context order. Input is oldest first. */
export function latestStatuses(statuses: readonly StoredCommitStatus[], commit: string): StoredCommitStatus[] {
  const latest = new Map<string, StoredCommitStatus>();
  for (const status of statuses) if (status.commit === commit) latest.set(status.context, status);
  return [...latest.keys()].sort().map(context => latest.get(context)!);
}

/**
 * Rolls up a commit's statuses. With no `required` list, every reported context is required. A required
 * context with no status is pending, so a missing check never looks like a pass.
 */
export function commitRollup(statuses: readonly CommitStatus[], required?: readonly string[]): RollupState {
  const names = required ?? statuses.map(s => s.context);
  // Nothing reported and nothing required is not a pass: the commit has no evidence yet.
  if (names.length === 0) return "pending";
  return rollupRequiredChecks(statuses, names);
}
