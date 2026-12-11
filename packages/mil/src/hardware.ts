/**
 * The hardware products that carry a MIL edition, mirroring
 * `HARDWARE_CATALOG[].hasMilEdition` in `packages/hardware/src/catalog.ts`.
 *
 * `packages/hardware` already depends on `@infinitum/geo-dat`, so importing it
 * from here and having it import `mil` back would be a cycle. The data is
 * therefore restated: `editions.test.ts` asserts the two agree in both
 * directions, so a drift between them fails under test.
 *
 * The product side of the contract lives here; `editions.ts` widens
 * `MilProductId` into the edition-level `MilProduct`.
 */

/** A hardware catalog id. `Flower`, `E(O)N` and `>_ARGUS` keep the catalog's exact casing. */
export type MilProductId = "DAEMON" | "SLUG" | "ORBIS" | "POLLEN" | "Flower" | "E(O)N" | ">_ARGUS";

export interface MilHardwareProduct {
  id: MilProductId;
  hasMilEdition: boolean;
}

/** The seven hardware products. All seven have a MIL edition today. */
export const MIL_HARDWARE_PRODUCTS: readonly MilHardwareProduct[] = [
  { id: "DAEMON", hasMilEdition: true },
  { id: "SLUG", hasMilEdition: true },
  { id: "ORBIS", hasMilEdition: true },
  { id: "POLLEN", hasMilEdition: true },
  { id: "Flower", hasMilEdition: true },
  { id: "E(O)N", hasMilEdition: true },
  { id: ">_ARGUS", hasMilEdition: true },
];
