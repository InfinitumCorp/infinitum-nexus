/**
 * MIL approval seal.
 * A MIL edition is not described in public token, data-sale or marketing
 * material until a person approves it (//RULES// §7, docs/MIL.md MIL-09).
 * A claim records the material it was written for; the seal renders only
 * once a named approver has signed that exact material off. Editing the text
 * after approval breaks the seal, so the copy that goes out is the copy that
 * was read.
 */
import { createHash } from "node:crypto";

export interface MilClaim {
  /** `mil_` prefix, then the edition id. */
  id: string;
  edition: string;
  material: string;
  materialSha256: string;
  status: "draft" | "unpublished" | "approved";
  approver?: string;
  approvedAt?: string;
  /** sha256 of the material, recomputed on every check. */
  sealSha256?: string;
}

export interface Seal {
  edition: string;
  approver: string;
  approvedAt: string;
  materialSha256: string;
}

export interface ClaimOptions {
  id?: string;
  now?: () => Date;
}

function digest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function createClaim(edition: string, material: string, opts: ClaimOptions = {}): MilClaim {
  if (!edition) throw new Error("edition is required");
  if (!material.trim()) throw new Error("material is empty");
  return {
    id: opts.id ?? `mil_${edition}_${digest(material).slice(0, 8)}`,
    edition,
    material,
    materialSha256: digest(material),
    status: "unpublished",
  };
}

/** Record the unpublished claim as reviewed and approved by a person. */
export function approveClaim(claim: MilClaim, approver: string, now: () => Date = () => new Date()): MilClaim {
  if (claim.status === "approved") {
    if (claim.approver === approver && claim.materialSha256 === digest(claim.material)) return claim;
    throw new Error(`${claim.id} is already approved by ${claim.approver}`);
  }
  if (!approver.trim()) throw new Error("approver is required");
  return {
    ...claim,
    status: "approved",
    approver: approver.trim(),
    approvedAt: now().toISOString(),
    sealSha256: digest(claim.material),
  };
}

/** The material changed after approval, so the seal is void. */
export function reviseClaim(claim: MilClaim, material: string): MilClaim {
  if (!material.trim()) throw new Error("material is empty");
  return {
    id: claim.id,
    edition: claim.edition,
    material,
    materialSha256: digest(material),
    status: "draft",
  };
}

export function isApproved(claim: MilClaim): boolean {
  return (
    claim.status === "approved" &&
    typeof claim.approver === "string" &&
    claim.approver.length > 0 &&
    claim.sealSha256 === digest(claim.material)
  );
}

/** Only an approved, unedited claim produces a seal. */
export function seal(claim: MilClaim): Seal {
  if (claim.status !== "approved") throw new Error(`${claim.id} is not approved`);
  if (!isApproved(claim)) throw new Error(`${claim.id} changed after approval, approve it again`);
  return {
    edition: claim.edition,
    approver: claim.approver!,
    approvedAt: claim.approvedAt!,
    materialSha256: claim.materialSha256,
  };
}

/** What a page may render for this claim: the seal when approved, else a marker. */
export function renderHeadline(claim: MilClaim): string {
  try {
    seal(claim);
  } catch {
    return `${claim.edition} (unapproved draft)`;
  }
  return `${claim.edition} — approved by ${claim.approver}`;
}
