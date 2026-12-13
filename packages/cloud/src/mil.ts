/**
 * Cumulus://Cloud MIL share gate.
 *
 * A file marked `mil` is not given a public share link until a person approves
 * that share. Unmarked files keep the existing share behavior. This does not
 * list the file on the public Data Exchange.
 */
import { DriveError } from "./drive/errors.ts";

export function reviewMilShare(classification: string | undefined, approver: string | undefined): void {
  if (classification === undefined || classification === "" || classification === "standard") return;
  if (classification !== "mil") throw new DriveError(400, "bad_classification", "Classification is standard or mil");
  if (typeof approver !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(approver)) {
    throw new DriveError(403, "mil_approval_required", "A person must approve a MIL share");
  }
}
