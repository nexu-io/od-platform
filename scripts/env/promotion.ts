import { isDeepStrictEqual } from "node:util";
import { readArchive, scoped } from "./release.ts";
import { digest, hash, layer, record, rows } from "./types.ts";
import type { Environment, Readers, Scope } from "./types.ts";
import type { Status } from "./status.ts";

const enforced = [
  "contract",
  "boundaries",
  "backend-api",
  "runtime-wiring",
  "assets",
  "business-config",
  "session",
  "rollback",
  "model-identity",
] as const;

function ref(value: unknown) {
  return typeof value === "string" &&
    /^(?:KASE-[0-9]+|dep_[0-9a-f]{32}|approval_[0-9a-f]{32}|run_[0-9a-f]{32})$/.test(value)
    ? value
    : null;
}

function identity(status: Status) {
  const e = status.evidence;
  return {
    gateway: e?.orbit.desired ?? null,
    backend: e?.backend.desired ?? null,
    generation: e?.release.pointer?.generation ?? null,
    orbitGeneration: e?.orbit.generation ?? null,
    manifest: e?.archive.inventory?.manifestDigest ?? null,
    gatewayGeneration: e?.gateway.generation ?? null,
    backendGeneration: e?.backend.generation ?? null,
    backendOrbitGeneration: e?.backendOrbit?.generation ?? null,
    hosts: e?.release.hosts ?? null,
    active: e?.release.pointer?.active ?? null,
    stable: e?.release.pointer?.stable ?? null,
    fallback: e?.release.pointer?.fallback ?? null,
    candidate: e?.release.pointer?.candidate ?? null,
    kill: e?.release.pointer?.kill ?? null,
  };
}

function graphVersions(status: Status) {
  const e = status.evidence;
  const pointer = e?.release.pointer;
  return [pointer?.stable, pointer?.candidate, pointer?.fallback].flatMap((version) => {
    const graph = version === "b4" ? e?.archive.inventory?.frontend : hash(version);
    return graph ? [graph] : [];
  });
}

function topology(
  source: Status,
  target: Status,
  from: Environment | null | undefined,
  to: Environment | null | undefined,
) {
  if (!from || !to) return null;
  const sourceProduct = from.apps[source.app];
  const targetProduct = to.apps[target.app];
  if (
    from.orbitApp !== to.orbitApp ||
    from.url === to.url ||
    !sourceProduct ||
    !targetProduct ||
    sourceProduct.package !== targetProduct.package ||
    sourceProduct.orbitApp !== targetProduct.orbitApp
  )
    return false;
  if (source.environment === "test" && target.environment === "staging") {
    return (
      from.orbitEnvironment === "test" &&
      to.orbitEnvironment === "prod" &&
      from.context !== to.context &&
      from.cluster !== to.cluster &&
      Boolean(to.orbitTargetUrl && to.orbitTargetUrl !== to.url)
    );
  }
  return (
    source.environment === "staging" &&
    target.environment === "prod" &&
    from.orbitEnvironment === "prod" &&
    to.orbitEnvironment === "prod" &&
    from.context === to.context &&
    from.cluster === to.cluster &&
    from.orbitTargetUrl === to.url
  );
}

function advisory(value: unknown) {
  return value === "pass" || value === "warn" || value === "fail" ? value : "unknown";
}

export async function promote(
  readers: Readers,
  scope: Scope,
  source: Status,
  target: Status,
  sourceConfig: Environment | null | undefined,
  config: Environment | null | undefined,
  candidate: string,
) {
  const se = source.evidence;
  const te = target.evidence;
  const from = identity(source);
  const to = identity(target);
  const pkg =
    config && Object.hasOwn(config.apps, scope.app) ? config.apps[scope.app]?.package : null;
  const archive = config && pkg ? await readArchive(readers, config, candidate, pkg) : null;
  const raw = record(await readers.evidence(scope, "promotion"));
  const valid =
    scoped(raw, scope, readers.now()) &&
    raw.from === source.environment &&
    raw.digest === candidate &&
    Object.entries(from).every(([key, value]) => key === "candidate" || value !== null) &&
    Object.entries(to).every(([key, value]) => key === "candidate" || value !== null) &&
    isDeepStrictEqual(raw.source, from) &&
    isDeepStrictEqual(raw.target, to);
  const hostRows = rows(raw.matrix);
  const retained = rows(raw.retained);
  const retainedArchives =
    config && pkg && valid
      ? await Promise.all(
          retained.map(async (item) => {
            const image = digest(item.gateway);
            const inventory = await readArchive(readers, config, image, pkg);
            const graph = hash(item.graph);
            const reference = ref(item.reference);
            const bound = Boolean(
              reference &&
              inventory.inventory &&
              digest(item.manifest) === inventory.inventory.manifestDigest &&
              (item.kind === "b4"
                ? graph === inventory.inventory.frontend
                : item.kind === "independent" && graph),
            );
            return { host: hash(item.host), graph, archive: inventory, bound, reference };
          }),
        )
      : [];
  const hosts = [
    ...new Set([
      ...(se?.release.hosts ?? []),
      ...(te?.release.hosts ?? []),
      ...(se?.release.pointer?.hostFingerprints ?? []),
      ...(te?.release.pointer?.hostFingerprints ?? []),
      ...retainedArchives.flatMap((item) => (item.host ? [item.host] : [])),
    ]),
  ].toSorted();
  const graphs = [
    ...new Set([
      ...graphVersions(source),
      ...graphVersions(target),
      ...retainedArchives.flatMap((item) => (item.graph ? [item.graph] : [])),
    ]),
  ].toSorted();
  const matrix = hosts.flatMap((host) =>
    graphs.map((graph) => {
      const matching = hostRows.filter(
        (item) => item.host === host && item.graph === graph && item.backend === to.backend,
      );
      const row = matching.length === 1 ? matching[0] : undefined;
      return {
        host,
        graph,
        backend: to.backend,
        result:
          valid && row?.result === "pass" && ref(row.reference)
            ? "pass"
            : valid && row?.result === "fail"
              ? "fail"
              : "unknown",
        reference: valid ? ref(row?.reference) : null,
      };
    }),
  );
  const gates = enforced.map((gate) => {
    const item = record(record(raw.gates)[gate]);
    return {
      gate,
      result:
        valid && item.result === "pass" && ref(item.reference)
          ? "pass"
          : valid && item.result === "fail"
            ? "fail"
            : "unknown",
      reference: valid ? ref(item.reference) : null,
    };
  });
  const api = {
    source: se?.archive.inventory?.apiBaseline ?? null,
    target: te?.archive.inventory?.apiBaseline ?? null,
    candidate: archive?.inventory?.apiBaseline ?? null,
    versionIndex: valid ? digest(raw.versionIndex) : null,
    backendBaseline: valid ? digest(raw.backendBaseline) : null,
    sharedPackages: archive?.inventory?.apiPackages ?? null,
  };
  const approvals = {
    kase: valid ? ref(raw.kase) : null,
    approval: valid ? ref(raw.approval) : null,
    restore: valid ? ref(raw.restore) : null,
  };
  const candidateArchiveMatched = Boolean(
    archive?.inventory &&
    se?.archive.inventory &&
    archive.inventory.manifestDigest === se.archive.inventory.manifestDigest,
  );
  const retainedVerified =
    valid &&
    Array.isArray(raw.retained) &&
    retainedArchives.length === retained.length &&
    retainedArchives.every(
      (item) => item.host && item.graph && item.bound && item.archive.state === "matched",
    ) &&
    hosts.every(
      (host) =>
        se?.release.hosts.includes(host) ||
        te?.release.hosts.includes(host) ||
        retainedArchives.some((item) => item.host === host && item.bound),
    ) &&
    (to.gateway !== candidate ||
      retainedArchives.some((item) => item.archive.release !== candidate));
  const baselineVerified = Boolean(
    api.source &&
    api.target &&
    api.candidate === api.source &&
    api.versionIndex &&
    api.backendBaseline,
  );
  const scopeAllowed =
    !se?.orbit.fixedDesign &&
    ((source.environment === "test" && target.environment === "staging") ||
      (source.environment === "staging" && target.environment === "prod"));
  const topologyVerified = topology(source, target, sourceConfig, config);
  const checks = {
    scope: scopeAllowed,
    topology: topologyVerified === true,
    coverage:
      "coveredApps" in source &&
      "coveredApps" in target &&
      isDeepStrictEqual(source.coveredApps, [scope.app]) &&
      isDeepStrictEqual(target.coveredApps, [scope.app]),
    sourceConverged: source.state === "matched",
    targetConverged: target.state === "matched",
    sourceDigest: from.gateway === candidate,
    testVerified: se?.orbit.testVerified === true,
    candidateArchiveMatched,
    retainedVerified,
    compatibility: valid && matrix.length > 0 && matrix.every((row) => row.result === "pass"),
    gates: valid && gates.every((gate) => gate.result === "pass"),
    baselineVerified,
    approvals: Boolean(approvals.kase && approvals.approval && approvals.restore),
  };
  const canPromote = Object.values(checks).every(Boolean);
  const blocked =
    !scopeAllowed ||
    topologyVerified === false ||
    (from.gateway !== null && from.gateway !== candidate) ||
    matrix.some((row) => row.result === "fail") ||
    gates.some((gate) => gate.result === "fail") ||
    (source.state === "matched" && !se?.orbit.testVerified) ||
    (archive?.inventory && se?.archive.inventory && !candidateArchiveMatched) ||
    source.state === "drift" ||
    source.state === "rolling" ||
    target.state === "drift" ||
    target.state === "rolling";
  const exitCode = canPromote ? 0 : blocked ? 1 : 2;
  return {
    scope: {
      from: source.environment,
      to: target.environment,
      app: scope.app,
      kind: "gateway-image",
    },
    requestedDigest: candidate,
    source: from,
    target: to,
    sourceState: source.state,
    targetState: target.state,
    checks,
    matrix,
    gates,
    api,
    archive: {
      candidate: archive,
      matchesSource: candidateArchiveMatched,
      retained: retainedArchives,
    },
    approvals,
    advisory: {
      shadow: valid ? advisory(raw.shadow) : "unknown",
      symbols: valid
        ? advisory(raw.symbols) !== "unknown"
          ? advisory(raw.symbols)
          : hash(raw.symbolReceipt)
            ? "receipt-present"
            : "unknown"
        : "unknown",
    },
    canPromote,
    determinate: canPromote || blocked,
    exitCode,
    ...layer(
      canPromote ? "matched" : blocked ? "drift" : "unavailable",
      canPromote ? "preflight passed" : "promotion blocked",
    ),
  };
}
