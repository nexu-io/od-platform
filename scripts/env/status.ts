import { readOrbit } from "./orbit.ts";
import { readArchive, readRelease } from "./release.ts";
import { aggregate, digest, layer } from "./types.ts";
import type { Environment, Readers, Scope } from "./types.ts";
import { readArgo, readWorkload } from "./workload.ts";

async function readStatus(readers: Readers, scope: Scope, config: Environment | null | undefined) {
  const identity = { ...scope, observedAt: new Date(readers.now()).toISOString() };
  const product = config?.apps[scope.app];
  if (!config || !product) {
    return {
      ...identity,
      state: "unconfigured" as const,
      reason: "environment or product not configured",
      evidence: null,
    };
  }
  const orbit = await readOrbit(readers, config, config.orbitApp);
  if (orbit.state === "unconfigured") {
    return { ...identity, state: orbit.state, reason: orbit.reason, orbit, evidence: null };
  }
  const [backendOrbit, gateway, header, argo, archive] = await Promise.all([
    product.orbitApp ? readOrbit(readers, config, product.orbitApp) : Promise.resolve(null),
    readWorkload(readers, config, config.gateway, "gateway", orbit.desired),
    readers.header(config.url).then(digest),
    readArgo(readers, config, config.argo, orbit),
    readArchive(readers, config, orbit.desired, product.package),
  ]);
  const archiveImages = [
    ...new Set(gateway.pods.flatMap((pod) => (pod.desired ? [pod.desired] : []))),
  ].filter((image) => image !== orbit.desired);
  const archives = [
    archive,
    ...(await Promise.all(
      archiveImages.map((image) => readArchive(readers, config, image, product.package)),
    )),
  ];
  const [backend, backendArgo, release] = await Promise.all([
    readWorkload(
      readers,
      config,
      product.workload,
      "api",
      backendOrbit?.backend ?? product.expectedDigest ?? orbit.backend,
    ),
    readArgo(readers, config, product.argo, backendOrbit),
    readRelease(readers, scope, product.package, gateway.pods, archives),
  ]);
  const ingress = {
    ...layer(
      !header || !orbit.desired ? "unavailable" : header === orbit.desired ? "matched" : "drift",
      !header
        ? "no release header"
        : header === orbit.desired
          ? "entrypoint reports desired digest"
          : "entrypoint not at desired digest",
    ),
    digest: header,
  };
  const evidence = {
    orbit,
    argo,
    gateway,
    ingress,
    backendOrbit,
    backendArgo,
    backend,
    archive,
    release,
  };
  const state = aggregate([
    ...Object.values(evidence).filter((value) => value !== null),
    ...archives,
  ]);
  const coveredApps = Object.keys(config.apps).toSorted();
  return {
    ...identity,
    state,
    reason: state === "matched" ? "all evidence matched" : "inspect per-layer differences",
    evidence: { ...evidence, archives },
    coveredApps,
  };
}

type ReadStatus = Awaited<ReturnType<typeof readStatus>>;
export type Status =
  | ReadStatus
  | (Scope & { observedAt: string; state: "unavailable"; reason: string; evidence: null });

export async function collect(
  readers: Readers,
  scope: Scope,
  config: Environment | null | undefined,
): Promise<Status> {
  try {
    return await readStatus(readers, scope, config);
  } catch {
    return {
      ...scope,
      observedAt: new Date(readers.now()).toISOString(),
      state: "unavailable",
      reason: "invalid or unreadable provider evidence",
      evidence: null,
    };
  }
}

export function statusExit(statuses: Status[], requireConverged: boolean) {
  if (statuses.some(({ state }) => ["unconfigured", "unavailable", "stale"].includes(state)))
    return 2;
  return requireConverged && statuses.some(({ state }) => state !== "matched") ? 1 : 0;
}

function versions(status: Status) {
  const e = status.evidence;
  return {
    gateway: e?.orbit.observed ?? null,
    frontend:
      e?.release.pointer?.active === "b4"
        ? (e.archive.inventory?.frontend ?? null)
        : (e?.release.pointer?.active ?? null),
    backend:
      e?.backend.pods.length && new Set(e.backend.pods.map((pod) => pod.image)).size === 1
        ? (e.backend.pods[0]?.image ?? null)
        : null,
    hostFingerprints: e?.release.hosts ?? null,
    generation: e?.release.pointer?.generation ?? null,
    archive: e?.archive.release ?? null,
  };
}

export function differences(statuses: Status[]) {
  return statuses.flatMap((source, index) =>
    statuses.slice(index + 1).map((target) => {
      const a = versions(source);
      const b = versions(target);
      return {
        from: source.environment,
        to: target.environment,
        fields: Object.entries(a).map(([field, left]) => {
          const right = b[field as keyof typeof b];
          return {
            field,
            source: left,
            target: right,
            state:
              left === null || right === null
                ? "unavailable"
                : JSON.stringify(left) === JSON.stringify(right)
                  ? "matched"
                  : "different",
          };
        }),
      };
    }),
  );
}
