/**
 * The four MIL rules as data (//RULES// §7, docs/MIL.md).
 *
 * An edition is never described in public token, data-sale or marketing
 * material, never reports to the public Data Exchange, never earns or carries
 * $AETHR rewards, and needs a person's approval before it is claimed.
 */

export type MilRuleId =
  | "no-public-exchange"
  | "no-rewards"
  | "no-public-material-unapproved"
  | "person-approval";

export interface MilRule {
  id: MilRuleId;
  text: string;
}

export const MIL_RULES: readonly MilRule[] = [
  {
    id: "no-public-exchange",
    text: "A MIL edition never reports to the public Data Exchange.",
  },
  {
    id: "no-rewards",
    text: "A MIL edition never earns or carries $AETHR rewards.",
  },
  {
    id: "no-public-material-unapproved",
    text: "A MIL edition is not described in public token, data-sale or marketing material.",
  },
  {
    id: "person-approval",
    text: "A person approves a MIL edition before it is claimed.",
  },
];

/** What a MIL edition must be able to state about itself. */
export interface MilRuleSubject {
  reportsToExchange: boolean;
  earnsRewards: boolean;
  publicMaterial: boolean;
}

/** The violated rule ids, in rule order. Empty when the subject keeps the rules. */
export function checkMilRules(subject: MilRuleSubject): string[] {
  const violated: string[] = [];
  if (subject.reportsToExchange) violated.push("no-public-exchange");
  if (subject.earnsRewards) violated.push("no-rewards");
  if (subject.publicMaterial) violated.push("no-public-material-unapproved");
  return violated;
}

export function assertMilRules(subject: MilRuleSubject): void {
  const violated = checkMilRules(subject);
  if (violated.length > 0) {
    const lines = violated.map((id) => `  ${id}: ${MIL_RULES.find((r) => r.id === id)?.text}`);
    throw new Error(`MIL rules violated: ${violated.join(", ")}\n${lines.join("\n")}`);
  }
}
