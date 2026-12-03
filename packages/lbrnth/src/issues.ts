import { LabyrinthError } from "./model.ts";

/**
 * Pure helpers for issues: input validation, closing keywords and cross-references. They hold no state, so the
 * service layer can call them inside one audited write and the tests can exercise them directly.
 */

export const ISSUE_TITLE_MAX = 256;
export const ISSUE_BODY_MAX = 65536;
export const LABEL_NAME_MAX = 50;
export const LABEL_PER_REPOSITORY_MAX = 200;
export const MILESTONE_TITLE_MAX = 100;
export const MILESTONES_PER_REPOSITORY_MAX = 100;
export const ISSUE_ASSIGNEES_MAX = 10;
export const ISSUE_LABELS_MAX = 20;

const fail = (code: LabyrinthError["code"], message: string): never => { throw new LabyrinthError(code, message); };

/** Words GitHub-style closing keywords use. A merged pull request that carries one closes the issue it names. */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d{1,9})\b/gi;
/** Any `#N` reference (not preceded by a word character, so `abc#12` and URLs with fragments are skipped). */
const MENTION = /(?<![\w&])#(\d{1,9})\b/g;

const positive = (raw: string): number | null => {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** Issue numbers a text closes when merged, in first-seen order without duplicates. */
export function closingIssueNumbers(text: string): number[] {
  const found = new Set<number>();
  for (const match of text.matchAll(CLOSING)) {
    const n = positive(match[1]);
    if (n !== null) found.add(n);
  }
  return [...found];
}

/** Every `#N` a text mentions, in first-seen order without duplicates. Mentions do not change state. */
export function issueMentions(text: string): number[] {
  const found = new Set<number>();
  for (const match of text.matchAll(MENTION)) {
    const n = positive(match[1]);
    if (n !== null) found.add(n);
  }
  return [...found];
}

export function checkIssueTitle(title: unknown): string {
  if (typeof title !== "string" || !title.trim() || title.length > ISSUE_TITLE_MAX) fail("invalid", `Title required (up to ${ISSUE_TITLE_MAX} characters)`);
  return (title as string).trim();
}

export function checkIssueBody(body: unknown): string {
  if (body === undefined) return "";
  if (typeof body !== "string" || body.length > ISSUE_BODY_MAX) fail("invalid", `Body up to ${ISSUE_BODY_MAX} characters`);
  return body as string;
}

/** Label names: 1 to 50 characters, no commas or line breaks, case-insensitively unique within a repository. */
export function checkLabelName(name: unknown): string {
  if (typeof name !== "string") fail("invalid", "Label name required");
  const trimmed = (name as string).trim();
  if (!trimmed || trimmed.length > LABEL_NAME_MAX || /[,\r\n]/.test(trimmed)) fail("invalid", `Label names are 1 to ${LABEL_NAME_MAX} characters with no commas or line breaks`);
  return trimmed;
}

/** Label colors are six hex digits, stored without the leading `#`. Missing means the default grey. */
export function checkLabelColor(color: unknown): string {
  if (color === undefined) return "ededed";
  if (typeof color !== "string" || !/^#?[0-9a-fA-F]{6}$/.test(color)) fail("invalid", "Label color must be six hex digits");
  return (color as string).replace(/^#/, "").toLowerCase();
}

export function checkMilestoneTitle(title: unknown): string {
  if (typeof title !== "string" || !title.trim() || title.length > MILESTONE_TITLE_MAX) fail("invalid", `Milestone title required (up to ${MILESTONE_TITLE_MAX} characters)`);
  return (title as string).trim();
}

/** Issue labels are a set of distinct names, each one a label that exists in the repository. */
export function checkLabelList(labels: unknown, known: ReadonlyArray<{ name: string }>): string[] {
  if (!Array.isArray(labels) || labels.length > ISSUE_LABELS_MAX) fail("invalid", `Up to ${ISSUE_LABELS_MAX} labels per issue`);
  const names = new Set<string>();
  for (const raw of labels as unknown[]) {
    const name = checkLabelName(raw);
    if (!known.some(l => l.name === name)) fail("not_found", "Label not found");
    names.add(name);
  }
  return [...names];
}

/** Assignees are member CIDs of the organization; the caller checks membership, this checks shape and size. */
export function checkAssignees(assignees: unknown): string[] {
  if (!Array.isArray(assignees) || assignees.length > ISSUE_ASSIGNEES_MAX) fail("invalid", `Up to ${ISSUE_ASSIGNEES_MAX} assignees per issue`);
  const out = new Set<string>();
  for (const cid of assignees as unknown[]) {
    if (typeof cid !== "string" || !/^[A-Za-z0-9._@:-]{1,200}$/.test(cid)) fail("invalid", "Assignee must be a member identifier");
    out.add(cid as string);
  }
  return [...out];
}
