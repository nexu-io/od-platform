import { subscribeFeatureDecision, type FeatureObservation } from "@opendesignai/shell-sdk";
import { useEffect, useState } from "react";
import { useAlpha } from "./context.ts";

const nodeId = "motion.platform.flag-probe";

export function FeatureProbe() {
  const { sdk } = useAlpha();
  const [allowed, setAllowed] = useState(false);
  const [receipt, setReceipt] = useState<FeatureObservation>();
  useEffect(
    () =>
      subscribeFeatureDecision(sdk, nodeId, ({ value }) => setAllowed(value), {
        capability: "session@1",
        report: setReceipt,
      }),
    [sdk],
  );
  return (
    <section>
      {allowed && <span data-testid="feature-marker">Synthetic feature enabled</span>}
      <output aria-label="Feature observation">{JSON.stringify(receipt)}</output>
    </section>
  );
}
