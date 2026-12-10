import type { FeatureDecision } from "../packages/contracts/src/feature-decision.ts";

export const FEATURE_PROBE = "motion.platform.flag-probe";
export const FEATURE_PROBE_PATH = `/__od/features/v1/${FEATURE_PROBE}`;
export const FEATURE_PROBE_PRODUCT = "motion-test-probe";

export type FeatureProbeDecision = FeatureDecision;
