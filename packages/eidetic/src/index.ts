export type { IdentityQuery, IdentityResult, EideticService } from "./interface.ts";
export { stubEidetic } from "./interface.ts";

export { createEideticLabyrinth } from "./labyrinth.ts";

export { SOURCES, source, canUse, setAuthorized, subjectKey, SourceError } from "./sources.ts";
export type { Source, SourceClass } from "./sources.ts";
export { Eidetic, shapeResolver, kindOf } from "./resolver.ts";
export type { Resolution, ResolveInput, LookupKind, SourceOutcome, Resolver, EideticOptions } from "./resolver.ts";
export { watch, judge, describeEvent, notable } from "./watch.ts";
export type { Watch, WatchEvent, WatchedObservation, ChangeOp } from "./watch.ts";
