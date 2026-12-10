import type { FeatureDecision, FeatureObservation } from "@opendesignai/contracts";

type RuntimeFixtureHost = {
  readFeatureDecision?: (nodeId: string) => unknown;
};

const disabled = { value: false, reason: "DISABLED" } satisfies FeatureDecision;
const error = { value: false, reason: "ERROR" } satisfies FeatureDecision;

function parseReply(reply: unknown, nodeId: string) {
  if (typeof reply !== "object" || reply === null) return;
  const {
    environment,
    plane,
    nodeId: observedNode,
    value,
    reason,
    generation,
    digest,
    expiresAt,
  } = reply as Record<string, unknown>;
  if (
    environment !== "test" ||
    plane !== "runtime" ||
    observedNode !== nodeId ||
    !(value === true
      ? reason === "STATIC"
      : value === false && (reason === "DISABLED" || reason === "FLAG_NOT_FOUND")) ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    typeof digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    typeof expiresAt !== "number" ||
    !Number.isSafeInteger(expiresAt)
  )
    return;
  return {
    decision: { value, reason, generation, digest } as FeatureDecision,
    expiresAt,
    generation,
    digest,
  };
}

// Bind one instance to one trusted Test host/subject/work version; recreate on context change.
export function createRuntimeFixtureAdapter(
  host: RuntimeFixtureHost | undefined,
  nodeId: string,
  now: () => number,
  report: (event: FeatureObservation) => void,
) {
  let disposed = false;
  let previous: { generation: number; digest: string } | undefined;
  function read(at: number): FeatureDecision {
    try {
      if (!host?.readFeatureDecision) return disabled;
      const reply = parseReply(host.readFeatureDecision(nodeId), nodeId);
      if (!reply || !(at < reply.expiresAt)) return error;
      if (
        previous &&
        (reply.generation < previous.generation ||
          (reply.generation === previous.generation && reply.digest !== previous.digest))
      )
        return error;
      previous = { generation: reply.generation, digest: reply.digest };
      return reply.decision;
    } catch {
      return error;
    }
  }
  return {
    decision(): FeatureDecision {
      if (disposed) return { ...disabled };
      if (typeof nodeId !== "string" || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(nodeId))
        return { ...error };
      let at: number;
      try {
        at = now();
      } catch {
        return { ...error };
      }
      if (!Number.isSafeInteger(at) || !Number.isFinite(new Date(at).getTime()))
        return { ...error };
      const decision = read(at);
      try {
        report({ ...decision, nodeId, observedAt: new Date(at).toISOString() });
      } catch {
        console.warn("Runtime fixture decision observation failed");
      }
      return { ...decision };
    },
    dispose() {
      disposed = true;
    },
  };
}
