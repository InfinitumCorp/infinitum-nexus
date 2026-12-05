export { FusionEngine, DEFAULT_CONFIG } from "./fusion.ts";
export type { Sensor, Detection, Track, TrackStatus, PictureEntry, FusionConfig } from "./fusion.ts";
export { initState, predict, update, mahalanobis2 } from "./kalman.ts";
export type { KalmanState } from "./kalman.ts";

export { createArgusLabyrinth } from "./labyrinth.ts";

export {
  CLASSIFICATION_RANK,
  emptyStats,
  redactFor,
  toMilEvidence,
  admitTrack,
  MilPicture,
} from "./mil.ts";
export type { Classification, MilOrigin, PlantHeld, MilPictureEvidence } from "./mil.ts";
