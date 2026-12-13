export { MIL_EDITIONS, isMilEdition, assertMilEdition, milEditionForProduct } from "./editions.ts";
export type { MilEditionId, MilEdition, MilProduct } from "./editions.ts";

export { MIL_HARDWARE_PRODUCTS } from "./hardware.ts";
export type { MilProductId as MilHardwareProductId, MilHardwareProduct } from "./hardware.ts";

export { MIL_RULES, checkMilRules, assertMilRules } from "./rules.ts";
export type { MilRuleId, MilRule, MilRuleSubject } from "./rules.ts";

export { ALL_MIL_PRODUCTS, MIL_OFFLOAD_REASON, MIL_SAMPLES, SOFTWARE_MIL_PRODUCTS, isSoftwareMilEdition, offload, stripMilPrefix, isPublicProduct } from "./offload.ts";
export type { Collector, OffloadResult, MilProductId, SoftwareMilProduct } from "./offload.ts";

export { approveClaim, createClaim, isApproved, renderHeadline, reviseClaim, seal } from "./approval.ts";
export type { ClaimOptions, MilClaim, Seal } from "./approval.ts";