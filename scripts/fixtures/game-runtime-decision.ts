import { context, fixture, key, registered, time } from "./feature-evaluation.ts";

export function gameRuntimeDecisionFixture() {
  const snapshot = fixture();
  function sample(evaluationContext = context) {
    const { bytes, registration, provider } = registered(snapshot);
    const decision = provider.resolveBooleanEvaluation(key, false, evaluationContext);
    return {
      bytes,
      registration,
      reply: {
        environment: snapshot.environment,
        plane: registration.plane,
        nodeId: key,
        expiresAt: snapshot.expiresAt,
        generation: registration.generation,
        digest: registration.digest,
        ...decision,
      },
    };
  }

  snapshot.flags[key] = false;
  const disabled = sample();
  snapshot.generation++;
  snapshot.flags[key] = true;
  const enabled = sample();
  const excluded = sample({
    ...context,
    identity: { ...context.identity, work: { id: "outside-fixture", version: "v1" } },
  });
  snapshot.generation++;
  snapshot.kills.push("example.persist");
  const killed = sample();
  return { fixture: true, time, nodeId: key, disabled, enabled, excluded, killed };
}
