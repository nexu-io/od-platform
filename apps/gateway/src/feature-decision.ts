import { isDeepStrictEqual } from "node:util";
import {
  ErrorCode,
  TypeMismatchError,
  OpenFeature,
  type EvaluationContext,
  type Provider,
} from "@openfeature/server-sdk";
import type { FeatureDecision } from "@opendesignai/contracts";
import {
  parseFeatureSnapshot,
  snapshotEvaluator,
  type Registration,
} from "../../../registry/feature-snapshot.ts";
import type { FeatureTree } from "../../../registry/feature-tree-types.ts";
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
let domainId = 0;

async function mismatch(): Promise<never> {
  throw new TypeMismatchError("Only boolean flags are supported");
}

function publishedTree(value: unknown): FeatureTree {
  if (!isDeepStrictEqual(value, featureTree)) throw new Error("Unpublished feature tree");
  return featureTree as FeatureTree;
}

function load({
  bytes,
  registration,
}: NonNullable<Awaited<ReturnType<TestFeatureInputs["read"]>>>) {
  const snapshot = parseFeatureSnapshot(bytes, registration, Date.now(), publishedTree);
  if (
    snapshot.plane !== "workbench" ||
    [...snapshot.scopes].some(
      ([id, scope]) =>
        snapshot.nodes.get(id)?.productId === FEATURE_PROBE_PRODUCT &&
        (scope.organizations !== undefined || scope.deniedOrganizations !== undefined),
    )
  )
    throw new Error("Invalid Test feature policy");
  return { evaluate: snapshotEvaluator(snapshot), registration, expiresAt: snapshot.expiresAt };
}

export function createTestFeatureDecision(registry: GatewayRegistry, inputs?: TestFeatureInputs) {
  const product = registry.products.find(
    ({ name, serviceUrl }) => name === MOTION_PRODUCT && serviceUrl,
  );
  const lease =
    inputs &&
    product &&
    leasedSnapshot(inputs.read, ({ registration }) => registration.generation, load, {
      name: "Test feature snapshot",
      continuous: true,
    });

  function current() {
    const snapshot = lease?.peek();
    if (snapshot?.status === "ready" && Date.now() < snapshot.value.expiresAt)
      return snapshot.value;
  }
  function decision(key: string, context: EvaluationContext): FeatureDecision {
    if (!product || !inputs || typeof context.targetingKey !== "string") return disabled;
    const snapshot = current();
    if (!snapshot) return lease?.peek().status === "missing" ? disabled : failure;
    const result = snapshot.evaluate.resolveBooleanEvaluation(key, false, {
      environment: "test",
      plane: "workbench",
      productId: FEATURE_PROBE_PRODUCT,
      productEnabled: true,
      coarseFlags: product.features ?? {},
      capabilities: [],
      identity: { accountId: context.targetingKey, organizations: [] },
    });
    return result.reason === "ERROR"
      ? failure
      : {
          ...result,
          generation: snapshot.registration.generation,
          digest: snapshot.registration.digest,
        };
  }
  const provider: Provider = {
    metadata: { name: "od-platform-leased-snapshot" },
    async resolveBooleanEvaluation(key, _default, context) {
      const result = decision(key, context);
      return {
        value: result.value,
        reason: result.reason,
        ...(result.reason === "ERROR" && { errorCode: ErrorCode.GENERAL }),
        ...(result.reason === "FLAG_NOT_FOUND" && { errorCode: ErrorCode.FLAG_NOT_FOUND }),
        ...(result.generation !== undefined && {
          flagMetadata: { generation: result.generation, digest: result.digest! },
        }),
      };
    },
    resolveStringEvaluation: mismatch,
    resolveNumberEvaluation: mismatch,
    resolveObjectEvaluation: mismatch,
  };
  const domain = lease && `od-test-features-${++domainId}`;
  const ready = domain && OpenFeature.setProviderAndWait(domain, provider);
  const client = domain && OpenFeature.getClient(domain);
  async function evaluate(identity: VerifiedIdentity | undefined): Promise<FeatureDecision> {
    if (!identity || !client) return disabled;
    await ready;
    const details = await client.getBooleanDetails(FEATURE_PROBE, false, {
      targetingKey: identity.accountId,
    });
    if (details.errorCode) return failure;
    const { generation, digest } = details.flagMetadata;
    return {
      value: details.value,
      reason: details.value ? "STATIC" : "DISABLED",
      ...(typeof generation === "number" && typeof digest === "string" && { generation, digest }),
    };
  }
  async function legacy(request: Request) {
    if (!inputs || !product) return disabled;
    try {
      return await evaluate(await inputs.identity(request));
    } catch {
      return failure;
    }
  }
  return Object.assign(legacy, {
    evaluate,
    revision: () => current()?.registration.digest ?? "unavailable",
  });
}
