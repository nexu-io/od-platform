export type FeatureDecision = {
  value: boolean;
  reason: "STATIC" | "DISABLED" | "FLAG_NOT_FOUND" | "ERROR";
  generation?: number;
  digest?: string;
};

export type FeatureObservation = FeatureDecision & {
  nodeId: string;
  observedAt: string;
};
