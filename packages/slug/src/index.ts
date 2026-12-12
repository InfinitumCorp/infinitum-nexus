/** SLUG logistics vehicle. Advisory only: resupply, CASEVAC, reconnaissance and relay. */
export { formatCallsign, isCallsign, CallsignRegistry } from "./callsign.ts";
export { AuditLog, Watchdog, geofenceStatus, releaseCasevac, speedLimitMs } from "./safety.ts";
export type { AuditEntry } from "./safety.ts";
export {
  makeCostMap,
  setCost,
  getCost,
  rasterNoGo,
  planAStar,
  DStarLite,
  fuseNavigation,
  deadReckonPose,
  blockedWithClearance,
  avoidStep,
} from "./nav.ts";
export type { Cell, CostMap, Pose2, GnssFix, Odometry, FuseOptions, FuseResult, VelocityReading } from "./nav.ts";
export { resupplyMission, casevacMission, reconMission, relayMission, cargoSummary } from "./missions.ts";
export type { GroundMission, MissionKind, CargoItem, DropPoint, ReconObservation, CasevacPriority } from "./missions.ts";
export { columnHeights, classifyGround, traversabilityCost, integrateLidar, decodeAndIntegrate, correctWithIcp, groundAvoidance } from "./perception.ts";
export type { GroundClass, GroundLimits, Column } from "./perception.ts";
export {
  lossOfLink,
  meshHealth,
  buildSignedHeartbeat,
  verifySignedHeartbeat,
  SignedLink,
  poseStamped,
  diagnostic,
  writeStatusMcap,
} from "./comms.ts";
export type { LinkAction, MeshPeer, PoseStamped, RosPath, DiagnosticStatus, SignedHeartbeat } from "./comms.ts";
export { VEHICLE_STATES, SlugVehicle, hashRoute } from "./vehicle.ts";
export type { VehicleState, ApprovalAction, TickInput } from "./vehicle.ts";
export { checkCommandCoreReport, MockOdin, publishSlug } from "./odin.ts";
export type { CommandCoreReport, CommandKind, SlugPublication, SlugPublishInput } from "./odin.ts";
export { Fleet, slugFleetApi } from "./api.ts";
export type { FleetRole } from "./api.ts";
export { simulateResupply, simulateCasevac, simulateRelay } from "./sim.ts";

/** Logistics, reconnaissance and relay. SLUG does not engage. */
export const SLUG_ENGAGEMENT = "none" as const;
export const SLUG_ROLE = "logistics-recon-relay" as const;
