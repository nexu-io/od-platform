import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../../registry/motion-delivery.ts";
import {
  checkKey,
  PointerConflict,
  readState,
  type PointerKey,
  type PointerStore,
} from "../../../apps/gateway/src/pointers/model.ts";

type Reduction = { weight: number; kill: boolean };

export type GuardWriteRequest = {
  key: PointerKey;
  expectedGeneration: number;
  reduction: Reduction;
  reason: string;
};

export type GuardWriter = {
  reduce(request: GuardWriteRequest, signal: AbortSignal): Promise<void>;
};

type GuardIdentity = {
  source: "guard";
  actor: string;
  key: PointerKey;
};

function validRequest(request: GuardWriteRequest) {
  return (
    isRecord(request) &&
    Object.keys(request).length === 4 &&
    Number.isSafeInteger(request.expectedGeneration) &&
    request.expectedGeneration >= 0 &&
    typeof request.reason === "string" &&
    /^[a-z][a-z0-9:-]{0,159}$/.test(request.reason) &&
    isRecord(request.reduction) &&
    Object.keys(request.reduction).length === 2 &&
    Number.isInteger(request.reduction.weight) &&
    request.reduction.weight >= 0 &&
    request.reduction.weight <= 100 &&
    typeof request.reduction.kill === "boolean"
  );
}

export function authorizeGuardWriter(
  store: PointerStore,
  identity: GuardIdentity,
  now = Date.now,
): GuardWriter {
  const grant = structuredClone(identity);
  checkKey(grant.key);
  if (
    grant.source !== "guard" ||
    typeof grant.actor !== "string" ||
    !/^[a-zA-Z0-9_:-]{1,128}$/.test(grant.actor)
  )
    throw new Error("Invalid guard identity");
  return Object.freeze({
    async reduce(request: GuardWriteRequest, signal: AbortSignal) {
      signal.throwIfAborted();
      const intent = structuredClone(request);
      if (!validRequest(intent) || !isDeepStrictEqual(intent.key, grant.key))
        throw new Error("Guard write denied");
      const { expectedGeneration, reduction, reason } = intent;
      const current = await store.read();
      if (current.environment !== grant.key.environment || current.app !== grant.key.app)
        throw new Error("Guard write denied");
      if (current.generation !== expectedGeneration) throw new PointerConflict();
      if (
        reduction.weight > current.weight ||
        (current.kill && !reduction.kill) ||
        (reduction.weight === current.weight && reduction.kill === current.kill)
      )
        throw new Error("Guard permission only allows reductions");
      signal.throwIfAborted();
      await store.compareAndSwap(
        expectedGeneration,
        { ...readState(current, true), ...reduction },
        {
          source: "guard",
          actor: grant.actor,
          at: new Date(now()).toISOString(),
          reason,
        },
      );
    },
  });
}
