import { readOrbit, servingDesignImage } from "./orbit.ts";
import { readArchive, readRelease } from "./release.ts";
import { aggregate, digest, identifier, layer, record, rows } from "./types.ts";
import type { Environment, Readers, Scope } from "./types.ts";
import { readArgo, readWorkload } from "./workload.ts";

async function readStatus(readers: Readers, scope: Scope, config: Environment | null | undefined) {
  const identity = { ...scope, observedAt: new Date(readers.now()).toISOString() };
  const product =
    config && Object.hasOwn(config.apps, scope.app) ? config.apps[scope.app] : undefined;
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
  const [backendOrbit, gateway, header, argo, archive, registry] = await Promise.all([
    product.orbitApp ? readOrbit(readers, config, product.orbitApp) : Promise.resolve(null),
    readWorkload(readers, config, config.gateway, "gateway", orbit.desired),
    readers.header(config.url).then(digest),
    readArgo(readers, config, config.argo, orbit),
    readArchive(readers, config, orbit.desired, product.package, orbit.fixedDesign),
    readers.registry(config.url),
  ]);
  const archiveImages = [
    ...new Set(gateway.pods.flatMap((pod) => (pod.image ? [pod.image] : []))),
  ].filter((image) => image !== orbit.desired);
  const archives = [
    archive,
    ...(await Promise.all(
      archiveImages.map(async (image) =>
        readArchive(
          readers,
          config,
          image,
          product.package,
          await servingDesignImage(readers, config, image),
        ),
      ),
    )),
  ];
  const [backend, backendArgo, release] = await Promise.all([
    readWorkload(
      readers,
      config,
      product.workload,
      "api",
      product.orbitApp
        ? (backendOrbit?.backend ?? null)
        : (product.expectedDigest ?? orbit.backend),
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
  const scopes = config.registryScopes ?? [Object.keys(config.apps).toSorted()];
  const published = record(registry).products;
  const observed = rows(published).map((item) => identifier(item.name));
  const registryValid =
    Array.isArray(published) &&
    observed.every(Boolean) &&
    new Set(observed).size === observed.length;
  const names = observed.toSorted();
  const configured = scopes.find(
    (expected) =>
      expected.length === names.length && expected.every((name, i) => name === names[i]),
  );
  const registryMatched = registryValid && configured !== undefined;
  const products = {
    ...layer(
      !registryValid ? "unavailable" : registryMatched ? "matched" : "drift",
      !registryValid
        ? "public product scope unreadable"
        : registryMatched
          ? "public product scope matches catalog"
          : "public product scope differs from catalog",
    ),
    configuredCount: (configured ?? scopes[0]!).length,
    observedCount: registryValid ? observed.length : null,
  };
  const evidence = {
    orbit,
    argo,
    gateway,
    ingress,
    products,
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
  const coveredApps = configured ?? [];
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
    gateway:
      e?.gateway.state === "matched" && e.orbit.state === "matched"
        ? (e.gateway.pods[0]?.image ?? null)
        : null,
    frontend: e?.release.state === "matched" ? e.release.frontend : null,
    backend:
      e?.backend.state === "matched" && (!e.backendOrbit || e.backendOrbit.state === "matched")
        ? (e.backend.pods[0]?.image ?? null)
        : null,
    hostFingerprints:
      e?.release.state === "matched" && e.release.hosts.length > 0 ? e.release.hosts : null,
    generation: e?.release.state === "matched" ? (e.release.pointer?.generation ?? null) : null,
    archive: e?.archive.state === "matched" ? e.archive.release : null,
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
