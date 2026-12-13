/**
 * +SPCTR MIL.
 *
 * The public CRM stays the public product. A MIL workspace uses this export,
 * which keeps the sample off the public Data Exchange, earns no rewards, and
 * is not public material. It does not add an engagement or weapon action.
 */
import { assertMilRules, offload, type Collector, type OffloadResult } from "@infinitum/mil";

export const SPCTR_MIL = "spectre-mil";

export function spectreMilSubject(): { reportsToExchange: false; earnsRewards: false; publicMaterial: false } {
  return { reportsToExchange: false, earnsRewards: false, publicMaterial: false };
}

export function exportSpectreMil(cid: string, collector?: Collector, sample?: unknown): Promise<OffloadResult> {
  assertMilRules(spectreMilSubject());
  return offload(SPCTR_MIL, cid, collector, sample);
}
