import { isDeepStrictEqual } from "node:util";
import {
  createTestFlagProvider,
  readSnapshot,
  type Registration,
} from "../../../registry/feature-evaluation.ts";
import type { VerifiedIdentity } from "../../../registry/feature-scope.ts";
import featureTree from "../../../registry/feature-tree.json" with { type: "json" };
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import type { GatewayRegistry } from "./registry.ts";
import { FEATURE_PROBE, FEATURE_PROBE_PRODUCT } from "../../../registry/feature-probe.ts";
import { leasedSnapshot } from "./leased-snapshot.ts";

export type TestFeatureInputs = {
  read: () => Promise<{ bytes: string; registration: Registration } | undefined>;
  identity: (request: Request) => Promise<VerifiedIdentity | undefined>;
};

const disabled = { value: false, reason: "DISABLED" } as const;
const failure = { value: false, reason: "ERROR" } as const;

export function createTestFeatureDecision(registry: GatewayRegistry, inputs?: TestFeatureInputs) {
  const product = registry.products.find(
    ({ name, serviceUrl }) => name === MOTION_PRODUCT && serviceUrl,
  );
  const lease =
    inputs &&
    leasedSnapshot(
      inputs.read,
      ({ registration }) => registration.generation,
      ({ bytes, registration }) => {
        const snapshot = readSnapshot(bytes, registration, Date.now());
        if (
          snapshot.plane !== "workbench" ||
          !isDeepStrictEqual(snapshot.raw.tree, featureTree) ||
          [...snapshot.scopes].some(
            ([id, scope]) =>
              snapshot.nodes.get(id)?.productId === FEATURE_PROBE_PRODUCT &&
              (scope.organizations !== undefined || scope.deniedOrganizations !== undefined),
          )
        )
          throw new Error("Invalid Test feature policy");
        return { provider: createTestFlagProvider(bytes, registration), registration };
      },
      { name: "Test feature snapshot" },
    );

  return async (request: Request) => {
    if (!inputs || !product || !lease) return disabled;
    try {
      const identity = await inputs.identity(request);
      if (!identity) return disabled;
      const snapshot = await lease.get();
      if (snapshot.status === "missing") return disabled;
      if (snapshot.status !== "ready") return failure;
      const { provider, registration } = snapshot.value;
      const decision = provider.resolveBooleanEvaluation(FEATURE_PROBE, false, {
        environment: "test",
        plane: "workbench",
        productId: FEATURE_PROBE_PRODUCT,
        productEnabled: true,
        coarseFlags: product.features ?? {},
        capabilities: [],
        identity,
      });
      if (decision.reason === "ERROR") return failure;
      return { ...decision, generation: registration.generation, digest: registration.digest };
    } catch {
      return failure;
    }
  };
}
