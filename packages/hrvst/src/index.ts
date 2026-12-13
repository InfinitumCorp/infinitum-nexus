/**
 * [HRVST]™ — permissioned capture into owner-controlled data.
 *
 * Capture → redact → quality → provenance on Firmament → Personal Silo or a licence on Exchange.
 * Opt-in only: nothing is captured without a grant for (owner, product).
 *
 * Existing pre-collection API (`createPacket`, `privacyFilter`, `licensePacket`, `keepInSilo`,
 * `PersonalSilo`, `locationSample`, `createHrvstLabyrinth`) is kept unchanged.
 */
export { createPacket, newPacketId, privacyFilter } from "./packet.ts";
export type { HarvestPacket, PacketInput } from "./packet.ts";
export { licensePacket, keepInSilo } from "./compat.ts";
export type { License } from "./compat.ts";
export { PersonalSilo } from "./silo.ts";

export { createHrvstLabyrinth } from "./labyrinth.ts";
export { locationSample } from "./location.ts";

// Collection core.
export { SOURCES, SOURCE_IDS, sourceDef, isSourceId, isLocating } from "./source.ts";
export type { SourceId, SourceDef, Capture, DataClass } from "./source.ts";

export { redactString, redactPayload, restrictFields } from "./redact.ts";
export type { Redaction, RedactionKind } from "./redact.ts";

export {
  ConsentLedger,
  ledgerStore,
  checkConsent,
  stateOf,
  hasScope,
  addScope,
  isExpired,
  BASE_SCOPES,
} from "./consent.ts";
export type { ConsentGrant, ConsentScope, ConsentState, ConsentCheck, GrantStore, GrantInput } from "./consent.ts";

export { fixPayload, defineGeofence, fenceCrossings, geohashCentre, speedAnomaly, MASKED_GEOHASH_CHARS } from "./location.ts";
export type { Fix, FixOptions, FixPayload, Geofence, FenceEvent } from "./location.ts";

export { vitalsPayload, pressure, readVitalsEnvironment } from "./telemetry.ts";
export type { BrowserVitals, VitalsSource, Pressure as TabPressure, Environment } from "./telemetry.ts";

export { reading, isStuck, rmsToDb, summarise, SensorWindow, SENSOR_RANGES, isSensorKind } from "./sensor.ts";
export type { SensorKind, SensorRange, Reading } from "./sensor.ts";

export { mediaPayload, captureFacts, bitrate } from "./media.ts";
export type { Shot, CaptureFacts, MediaPayload } from "./media.ts";

export { AccountRegistry, STALE_AFTER_MS } from "./account.ts";
export type { ConnectedAccount, AccountProvider, AccountState, ConnectInput } from "./account.ts";

export { scoreQuality, qualityReport, weightsFor, DEFAULT_WEIGHTS } from "./quality.ts";
export type { Quality, QualityWeights, QualityInput, QualityReport } from "./quality.ts";

export { RateLimiter, rateRule, MIN_INTERVAL_MS, MAX_INTERVAL_MS } from "./rate.ts";
export type { RateRule, RateDecision } from "./rate.ts";

export { DailyBudget, dayKey, limitsFor, limitText, signReceipt, verifyReceipt, CAPABILITIES } from "./budget.ts";
export type { Plan, Capability, Budget, BudgetSnapshot, Receipt, ReceiptCheck } from "./budget.ts";

export { DropLog } from "./drop.ts";
export type { Drop, DropReason, DropSink } from "./drop.ts";

export {
  BUILTIN_CATCHERS,
  catcher,
  matchCatcher,
  liveLastCatcher,
  idleLowBatteryCatcher,
  nearDuplicateCatcher,
  hiddenTabCatcher,
  quietMailCatcher,
  saturatedSensorCatcher,
} from "./catcher.ts";
export type { Catcher, CatcherInput, Verdict, CatcherInputSpec } from "./catcher.ts";

export { selectSurvivors, coverage as survivorCoverage } from "./survivor.ts";
export type { SurvivorCandidate, Profile, SurvivorPlan } from "./survivor.ts";

export { coach, nextAction, profileCoverage } from "./coach.ts";
export type { Advice, AdviceKind, CoachPacket, CoachProfile } from "./coach.ts";

export { policy, fieldsFor, activeSources, PolicyError, DEFAULT_MIN_QUALITY, DEFAULT_RETENTION_DAYS } from "./policy.ts";
export type { CollectionPolicy, PolicyInput } from "./policy.ts";
export { POLICIES } from "./registry.ts";

export { capture, usableUses } from "./capture.ts";
export type { CaptureInput, CaptureContext } from "./capture.ts";

export { packetDigest, recordProvenance, verifyProvenance } from "./provenance.ts";
export type { ProvenanceInput, ProvenanceCheck } from "./provenance.ts";

export { licence, permittedUses, withdraw, isUse, USES, TERMS } from "./licence.ts";
export type { Licence, LicenceVerdict, LicenceInput, Use, Terms } from "./licence.ts";

export { HttpTransport, SinkTransport, Outbox } from "./push.ts";
export type { Transport, Reject, RejectKind, HttpTransportOptions, FetchLike, BatchTransport } from "./push.ts";

export { Collector, wire, wireProduct, zoneOffsetMinutes, pointerNow } from "./hub.ts";
export type { WireOptions, OwnStats, CollectInput, CollectResult, KeepResult } from "./hub.ts";

export { Monitor } from "./monitor.ts";
export type { MonitorOptions, ScopedMonitor } from "./monitor.ts";

export {
  WIRE,
  wireAny,
  inProcess,
  http,
  wireVeil,
  wireSpectre,
  wireFabric,
  wireEon,
  wireAether,
  wireArchitect,
  wireScalvs,
  wireMetatron,
  wireCumulus,
  wireFirm,
  wireFirmament,
  wireEidetic,
  wireExchange,
  wireOdin,
} from "./products.ts";
export type { HeadOptions, WiredProduct } from "./products.ts";

// The service, its credentials, receipts and the product-side window API.
export { SurveillanceService, ExpiredError, serviceHead } from "./service.ts";
export type { ServiceOptions, Stats, Desk } from "./service.ts";
export { SHARED_SILO } from "./monitor.ts";
export { createGuard, ROUTES } from "./guard.ts";
export type { Guard, RouteMethod } from "./guard.ts";
export { createAgent, watchPresence } from "./agent.ts";
export type { Agent, AgentOptions } from "./agent.ts";
export { accept, dropCab, CoinBook } from "./coin.ts";
export type { Coin } from "./coin.ts";
export { Pipeline, password, DEFAULT_TICK_MS } from "./collect.ts";
export type { Collection, PipelineSource, PipelineOptions } from "./collect.ts";
export { saveState, loadState, vaultPath } from "./persist.ts";
export type { PersistedState } from "./persist.ts";
export { readVitalsFile, ingestVitalsFile, writeVitals, clearVitals, vitalsPath, liveMarker } from "./vitals.ts";
export type { VitalsFile } from "./vitals.ts";
export { locationSource, browserSource, sensorSource, geofenceSource, activitySource, mediaSource, defaultPipeline } from "./source-live.ts";
export type { Props } from "./source-live.ts";
export { mintWatcher, watcherValid, Receiver, WATCHER_TTL_MS } from "./livesync.ts";
export type { Watcher } from "./livesync.ts";
export { sealPayload, openPayload, isSealed, ownerKey, newSiloSecret, shield, unshield, sealedBytes } from "./atrest.ts";
export type { DocumentedPayload } from "./atrest.ts";
export { SiloFullError, SiloEntryError, DEFAULT_SILO_CAP_BYTES } from "./silo.ts";
export type { SiloEntry, StoredPacket } from "./silo.ts";
export * as api from "./api.ts";

// The per-product heads and the survey over them.
export { veilCollector, captureBrowserWorkload } from "./veil.ts";
export { spectreCollector, captureDealOutcome, captureMailVolume, captureWorkspaceAction } from "./spectre.ts";
export { fabricCollector, captureCall, captureThread } from "./fabric.ts";
export { eonCollector, captureReading, captureIntent, captureWearableFix } from "./eon.ts";
export { aetherCollector, captureHopPath, captureNodeFix, captureNodeReading } from "./aether.ts";
export { architectCollector, captureRun } from "./architect.ts";
export { scalvsCollector, captureAgentTask } from "./scalvs.ts";
export { metatronCollector, captureForecast, scoreAgainst } from "./metatron.ts";
export { cumulusCollector, captureVaultChange, captureVaultMedia } from "./cumulus.ts";
export { firmCollector, captureWalletAction } from "./firm.ts";
export { firmamentCollector, captureAppend } from "./firmament.ts";
export { eideticCollector, captureDossier, licenseDossier } from "./eidetic.ts";
export { exchangeCollector, captureListing, exchangeable } from "./exchange.ts";
export { odinCollector, captureMissionFix, captureMissionReading, captureOptic } from "./odin.ts";
export { inWire, inSink, inHttp } from "./inwire.ts";
export type { InWireOptions, ProductTransport } from "./inwire.ts";
export { PRODUCT_HEADS, coverage, militaryProducts } from "./wiring.ts";
export { militaryHold } from "./mil.ts";
export type { MilitaryHold } from "./mil.ts";
export type { ProductWiring, WiredProductId } from "./wiring.ts";
