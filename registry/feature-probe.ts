export const FEATURE_PROBE = "motion.platform.flag-probe";
export const FEATURE_PROBE_PATH = `/__od/features/v1/${FEATURE_PROBE}`;
export const FEATURE_PROBE_PRODUCT = "motion-test-probe";

export type FeatureProbeDecision = {
  value: boolean;
  reason: "STATIC" | "DISABLED" | "FLAG_NOT_FOUND" | "ERROR";
  generation?: number;
  digest?: string;
};
