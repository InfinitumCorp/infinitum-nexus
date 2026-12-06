/** Conjure™: the swarm prediction feature built into Infinitum products. */
export {
  createSimulation, step as conjureStep, inject as conjureInject, fork as conjureFork, writeReport as conjureReport,
  interview as conjureInterview, estimateCalls as conjureEstimate, routerComplete, parseJson, ConjureError,
} from "./conjure.ts";
export type { Simulation, Persona, Post, Report as ConjureReport, RoundStats, Complete, Entity, Relation } from "./conjure.ts";

/** Modeling layer (conjure-model-v2): read-outs computed from a simulation, no extra AI calls. */
export {
  MODEL_ID as CONJURE_MODEL_ID, ensembleProbability, trajectory as stanceTrajectory, polarization as stancePolarization,
  opinionLeaders, entityMomentum, forecastModel as conjureForecastModel,
} from "./conjure.ts";
export type {
  ForecastModel, Ensemble, ProbabilityBand, Trajectory, Dynamics, PolarizationClass, OpinionLeader, EntityMomentum,
} from "./conjure.ts";

/** Story & futures layer (conjure-story-v1): narrative and counterfactuals, no extra AI calls. */
export {
  STORY_ID as CONJURE_STORY_ID,
  suggestScenarios as conjureScenarios, echoChambers as conjureEchoChambers,
  swarmStory as conjureSwarmStory, renderForecastCard as conjureForecastCard,
} from "./conjure.ts";
export type { BranchSuggestion, EchoChambers, SwarmStory } from "./conjure.ts";

/** Tarot layer (conjure-tarot-v1): the swarm's own data dealt as earned archetypes. */
export {
  TAROT_ID as CONJURE_TAROT_ID, TAROT_DISCLAIMER as CONJURE_TAROT_DISCLAIMER,
  drawTarot as conjureTarot, renderCardFace as conjureCardFace,
} from "./conjure.ts";
export type { TarotReading, TarotCard } from "./conjure.ts";

export { createConjureLabyrinth } from "./labyrinth.ts";

/** Seed a forecast from the web with Infinitum Search when no material was given. */
export { webSeed } from "./web-seed.ts";
export type { WebSeed } from "./web-seed.ts";

/** @conjure: reach Conjure from any product by mentioning it. */
export {
  parseConjureMention, hasConjureMention, formatForecast, createConjureLive, conjureLiveFromEnv, handleConjureMention, ConjureApiError,
} from "./mention.ts";
export type { ConjureMention, LivePrediction, PredictOptions, ConjureLiveClient } from "./mention.ts";
