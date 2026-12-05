/**
 * MIL platform editions (MIL-03) and the MIL base station (MIL-04).
 *
 * A MIL edition is `<product>-MIL` with the edition id `<product>-mil`. It is
 * the civil product with a real, software-declared delta on top, never a
 * replacement for it: every civil command and every civil telemetry field stays
 * accepted and reported, and extra commands are added. Every MIL command is
 * approval-gated, because a person approves MIL material before it is claimed
 * (//RULES// §7, docs/MIL.md).
 *
 * The `differences` strings below are SOFTWARE-SIDE DECLARED differences: what
 * the tasking interface changes and what the profile claims. They are not
 * measured airframe specs — no mass, endurance, range or EMC figure here comes
 * from a test campaign. They also say nothing about the public Data Exchange:
 * whether a MIL platform offloads there is MIL-08 in `packages/mil`, and this
 * package does not import it.
 */
import { checkedTask, HARDWARE_CATALOG, type CheckedTask, type HardwareProductId } from "./catalog.ts";
import { task } from "./interface.ts";

/** The MIL editions this package builds. */
export type MilHardwareProductId = "DAEMON-MIL" | "SLUG-MIL" | "ORBIS-MIL" | "POLLEN-MIL" | "Flower-MIL";

export interface MilVariant {
  /** 'DAEMON-MIL' */
  id: MilHardwareProductId;
  /** 'DAEMON' */
  base: HardwareProductId;
  /** 'daemon-mil' */
  edition: string;
  /** Real differences from the civil product. */
  differences: readonly string[];
}

/** The extra commands a MIL platform accepts on top of its civil profile. */
export const MIL_EXTRA_COMMANDS: Readonly<Record<MilHardwareProductId, readonly string[]>> = {
  "DAEMON-MIL": ["deg_radius_flight", "terrain_match", "relay_uplink"],
  "SLUG-MIL": ["waypoint_file", "power_save_march", "relay_uplink"],
  "ORBIS-MIL": ["structure_scan", "signal_sniff", "relay_uplink"],
  "POLLEN-MIL": ["swarm_deploy", "blackout_cycle", "relay_uplink"],
  "Flower-MIL": ["enrol_mil_keys", "set_defence_mode"],
};

export const MIL_VARIANTS: Readonly<Record<MilHardwareProductId, MilVariant>> = {
  "DAEMON-MIL": {
    id: "DAEMON-MIL",
    base: "DAEMON",
    edition: "daemon-mil",
    differences: [
      "jamming-resistant command and telemetry link on top of the civil link",
      "GNSS-denied navigation: terrain-match fixes and a dead-reckoned return leg",
      "MIL key enrolment, so a platform joins a MIL theatre, not the civil fleet",
      "extra tasking: deg_radius_flight (degrees-only), terrain_match, relay_uplink",
    ],
  },
  "SLUG-MIL": {
    id: "SLUG-MIL",
    base: "SLUG",
    edition: "slug-mil",
    differences: [
      "jamming-resistant command and telemetry link on top of the civil link",
      "GNSS-denied navigation from wheel odometry and terrain match",
      "MIL key enrolment, so a drone joins a MIL theatre, not the civil fleet",
      "extra tasking for convoy work: waypoint_file, power_save_march, relay_uplink",
    ],
  },
  "ORBIS-MIL": {
    id: "ORBIS-MIL",
    base: "ORBIS",
    edition: "orbis-mil",
    differences: [
      "jamming-resistant command and telemetry link on top of the civil link",
      "GNSS-denied navigation that holds last-known fix instead of acquiring (indoor-first)",
      "MIL key enrolment, so a sphere joins a MIL theatre, not the civil fleet",
      "extra tasking for building clearance: structure_scan, signal_sniff, relay_uplink",
    ],
  },
  "POLLEN-MIL": {
    id: "POLLEN-MIL",
    base: "POLLEN",
    edition: "pollen-mil",
    differences: [
      "unit-to-unit mesh that survives loss of the base link for the whole swarm",
      "GNSS-denied formation hold from relative ranging between units",
      "MIL key enrolment at the base, pushed to every unit at launch_swarm",
      "extra tasking: swarm_deploy, blackout_cycle (RF quiet), relay_uplink",
    ],
  },
  "Flower-MIL": {
    id: "Flower-MIL",
    base: "Flower",
    edition: "flower-mil",
    differences: [
      "docks MIL platforms only; the civil fleet is rejected at the pad",
      "enrol_mil_keys assigns a new platform's MIL key before it may dock",
      "set_defence_mode switches the station between its civil and MIL profiles",
      "MIL link to the MIL theatre on top of the civil base-station link",
    ],
  },
};

const MIL_BY_BASE: ReadonlyMap<HardwareProductId, MilVariant> = new Map(
  Object.values(MIL_VARIANTS).map((v) => [v.base, v] as const),
);

/** The MIL variant of a civil hardware product, if one is declared. */
export function milVariantOf(base: HardwareProductId): MilVariant | undefined {
  return MIL_BY_BASE.get(base);
}

/** Narrows a string to a MIL platform id. */
export function isMilPhysical(id: string): id is MilHardwareProductId {
  return Object.prototype.hasOwnProperty.call(MIL_VARIANTS, id);
}

export interface MilCheckedTask extends CheckedTask {
  variant: MilHardwareProductId;
  edition: string;
}

/**
 * Task a MIL platform. Resolves the base profile and reuses `checkedTask()`, so
 * an unknown command still throws with the civil acceptance list; the civil
 * commands stay live and the MIL extras are added. Every MIL task needs
 * approval, whatever the civil profile says.
 */
export function checkedMilTask(variant: MilHardwareProductId, command: string): MilCheckedTask {
  const mil = MIL_VARIANTS[variant];
  if (!mil) throw new Error(`unknown MIL platform ${variant}`);
  const extra = MIL_EXTRA_COMMANDS[variant];
  if (!HARDWARE_CATALOG[mil.base].commands.includes(command) && !extra.includes(command)) {
    throw new Error(
      `${variant} does not accept "${command}" (accepts: ${[...HARDWARE_CATALOG[mil.base].commands, ...extra].join(", ")})`,
    );
  }
  // The civil profile cannot check a MIL-only command, so the extras pass
  // through unchecked here; the guard above is the acceptance check for both.
  const checked = HARDWARE_CATALOG[mil.base].commands.includes(command) ? checkedTask(mil.base, command) : null;
  return {
    ...(checked ?? task(variant, command)),
    product: variant,
    needsApproval: true,
    variant,
    edition: mil.edition,
  };
}

export interface DockAssignment {
  pad: number;
  platform: MilHardwareProductId;
  batteryPct: number;
}

interface Arrival {
  platform: string;
  batteryPct: number;
}

/** An arrival whose platform the guard has already narrowed. */
interface MilArrival {
  platform: MilHardwareProductId;
  batteryPct: number;
}

function byBattery(a: MilArrival, b: MilArrival): number {
  if (a.batteryPct !== b.batteryPct) return a.batteryPct - b.batteryPct;
  return a.platform < b.platform ? -1 : a.platform > b.platform ? 1 : 0;
}

/**
 * Assign arriving MIL platforms to pads. The lowest battery charges first, on
 * the soonest-free pad, so a high-battery return does not take the pad the
 * worst unit needs. The result is sorted by ascending battery. Only the MIL
 * base station docks MIL platforms: `flower` and every arrival are taken as
 * strings, so a civil id is rejected at runtime instead of by the type checker.
 */
export function milDock(
  flower: string,
  arrivals: readonly { platform: string; batteryPct: number }[],
  pads: number,
): DockAssignment[] {
  if (flower !== "Flower-MIL") {
    throw new Error(`${flower} is not the MIL base station; MIL platforms dock on Flower-MIL only`);
  }
  if (!Number.isInteger(pads) || pads < 1) throw new Error(`pads must be an integer >= 1, got ${pads}`);
  const checked: MilArrival[] = [];
  for (const arrival of arrivals) {
    if (!isMilPhysical(arrival.platform)) {
      throw new Error(`${arrival.platform} is not a MIL platform; Flower-MIL docks *-MIL platforms only`);
    }
    checked.push({ platform: arrival.platform, batteryPct: arrival.batteryPct });
  }
  const padFreeAt = Array.from({ length: pads }, () => 0);
  return checked.sort(byBattery).map((arrival) => {
    let pad = 0;
    for (let i = 1; i < padFreeAt.length; i++) if (padFreeAt[i] < padFreeAt[pad]) pad = i;
    padFreeAt[pad]++;
    return { pad, platform: arrival.platform, batteryPct: arrival.batteryPct };
  });
}
