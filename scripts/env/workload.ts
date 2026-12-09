import {
  fresh,
  digest,
  identifier,
  imageDigest,
  integer,
  layer,
  record,
  rows,
  timestamp,
} from "./types.ts";
import type { Environment, Layer, Readers } from "./types.ts";
import type { OrbitEvidence } from "./orbit.ts";

export interface Pod {
  name: string | null;
  uid: string | null;
  desired: string | null;
  image: string | null;
  ready: boolean;
  startedAt: string | null;
  deleting: boolean;
}

const container = (value: unknown, name: string) => rows(value).find((item) => item.name === name);

function ownedBy(value: unknown, kind: string, uid: string) {
  return rows(record(value).ownerReferences).some(
    (ref) => ref.kind === kind && ref.uid === uid && ref.controller === true,
  );
}

export async function readWorkload(
  readers: Readers,
  config: Environment,
  workload: string,
  name: string,
  expected: string | null,
) {
  const [depRaw, setsRaw, podsRaw] = await Promise.all([
    readers.kube(config, config.namespace, ["deployment", workload]),
    readers.kube(config, config.namespace, ["replicasets"]),
    readers.kube(config, config.namespace, ["pods"]),
  ]);
  const dep = record(depRaw);
  const meta = record(dep.metadata);
  const spec = record(dep.spec);
  const status = record(dep.status);
  const podSpec = record(record(spec.template).spec);
  const desired = imageDigest(container(podSpec.containers, name)?.image);
  const uid = identifier(meta.uid);
  const generation = integer(meta.generation);
  const observedGeneration = integer(status.observedGeneration);
  const replicas = integer(spec.replicas);
  const sets = new Set(
    rows(record(setsRaw).items)
      .filter((rs) => uid && ownedBy(rs.metadata, "Deployment", uid))
      .map((rs) => identifier(record(rs.metadata).uid))
      .filter((id): id is string => id !== null),
  );
  const pods: Pod[] = rows(record(podsRaw).items)
    .filter((pod) => [...sets].some((id) => ownedBy(pod.metadata, "ReplicaSet", id)))
    .map((pod) => {
      const m = record(pod.metadata);
      const s = record(pod.status);
      const p = record(pod.spec);
      const cs = container(s.containerStatuses, name);
      return {
        name: identifier(m.name),
        uid: identifier(m.uid),
        desired: imageDigest(container(p.containers, name)?.image),
        image: imageDigest(cs?.imageID),
        ready:
          cs?.ready === true &&
          rows(s.conditions).some(
            (condition) => condition.type === "Ready" && condition.status === "True",
          ),
        startedAt: timestamp(record(record(cs?.state).running).startedAt),
        deleting: Boolean(m.deletionTimestamp),
      };
    });
  let state: Layer;
  if (
    meta.name !== workload ||
    meta.namespace !== config.namespace ||
    !uid ||
    !desired ||
    !Array.isArray(record(setsRaw).items) ||
    !Array.isArray(record(podsRaw).items) ||
    generation === null ||
    observedGeneration === null ||
    replicas === null ||
    replicas === 0
  ) {
    state = layer("unavailable", "missing deployment or pod inventory");
  } else if (
    !expected ||
    !pods.every((pod) => pod.uid && pod.name && pod.image && pod.startedAt && pod.desired)
  ) {
    state = layer(
      "unavailable",
      !expected ? "no independent expected digest" : "pod image identity incomplete",
    );
  } else if (pods.some((pod) => pod.image !== pod.desired)) {
    state = layer(
      "unavailable",
      "runtime image digest differs; platform manifest mapping required",
    );
  } else if (expected !== desired) {
    state = layer("drift", "deployment differs from release");
  } else if (
    generation !== observedGeneration ||
    status.updatedReplicas !== replicas ||
    status.readyReplicas !== replicas ||
    status.availableReplicas !== replicas ||
    pods.length !== replicas ||
    pods.some((pod) => !pod.ready || pod.deleting || pod.desired !== desired)
  ) {
    state = layer("rolling", "deployment not fully rolled out");
  } else {
    state = layer("matched", "all replicas run desired digest");
  }
  return { ...state, desired, expected, generation, observedGeneration, replicas, pods };
}

export async function readArgo(
  readers: Readers,
  config: Environment,
  app: string | undefined,
  orbit: OrbitEvidence | null,
) {
  if (!app)
    return {
      ...layer(
        config.orbitEnvironment.startsWith("lane_") ? "matched" : "unavailable",
        config.orbitEnvironment.startsWith("lane_")
          ? "not applicable to lane executor"
          : "Argo binding missing",
      ),
      generation: null,
      observedAt: null,
    };
  const data = record(await readers.kube(config, "argocd", ["application", app]));
  const metadata = record(data.metadata);
  const status = record(data.status);
  const annotations = record(metadata.annotations);
  const raw = annotations["orbit.powerformer.net/generation"];
  const generation = typeof raw === "string" && /^\d+$/.test(raw) ? integer(Number(raw)) : null;
  const observedAt = timestamp(status.reconciledAt);
  const spec = record(data.spec);
  const values = [...rows(spec.sources), record(spec.source)].map((source) =>
    record(record(source.helm).valuesObject),
  );
  const expected = app === config.argo ? (orbit?.desired ?? null) : (orbit?.backend ?? null);
  const desiredDigests = values.flatMap((value) => {
    const leaf = app === config.argo ? record(value.image) : record(record(value.images).api);
    const image = digest(leaf.digest);
    return image ? [image] : [];
  });
  const desired = desiredDigests.length === 1 ? desiredDigests[0] : null;
  const summary = record(status.summary);
  const observed =
    Array.isArray(summary.images) &&
    expected &&
    summary.images.some((value: unknown) => imageDigest(value) === expected)
      ? expected
      : null;

  let state: Layer;
  if (
    metadata.name !== app ||
    record(spec.destination).namespace !== config.namespace ||
    generation === null ||
    !observedAt ||
    orbit?.generation == null ||
    !desired ||
    !expected
  ) {
    state = layer("unavailable", "missing Argo observation or Orbit generation");
  } else if (!fresh(observedAt, readers.now())) {
    state = layer("stale", "Argo reconciliation expired");
  } else if (
    generation !== orbit.generation ||
    desired !== expected ||
    record(status.sync).status === "OutOfSync"
  ) {
    state = layer("drift", "Argo generation or sync differs");
  } else if (
    record(status.sync).status !== "Synced" ||
    record(status.health).status !== "Healthy"
  ) {
    state = layer("rolling", "Argo not healthy and synced");
  } else if (!observed) {
    state = layer("unavailable", "Argo image summary missing expected digest");
  } else {
    state = layer("matched", "Argo synced approved generation");
  }
  return { ...state, generation, observedAt, expected, desired, observed };
}
