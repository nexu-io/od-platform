import { createHash } from "node:crypto";
import { migrateLegacy } from "../../apps/gateway/src/pointers/legacy.ts";
import { readPointer, selectedRelease } from "../../apps/gateway/src/pointers/model.ts";
import { digest, fresh, hash, integer, layer, record, rows, timestamp } from "./types.ts";
import type { Environment, Readers, Scope } from "./types.ts";
import type { Pod } from "./workload.ts";

function sha(value: unknown) {
  return "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonical(item)]),
  );
}

const validVersion = (value: unknown) =>
  typeof value === "string" && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value) ? value : null;

function manifest(value: unknown, pkg: string) {
  const input = record(value);
  if (
    input.schema !== 1 ||
    !Object.keys(record(input.assets)).length ||
    !Object.values(record(input.assets)).every(hash)
  )
    return null;
  const product = record(record(input.products)[pkg]);
  const report = record(input.contractReportEvidence);
  const packages = rows(report.packages);
  const reportDigest = digest(input.contractReport);
  const apiPackages = ["@opendesignai/contracts", "@opendesignai/shell-sdk"].map((name) => {
    const matches = packages.filter((item) => record(item.candidate).name === name);
    const item = matches.length === 1 ? matches[0] : null;
    const baseline = record(item?.baseline);
    const candidate = record(item?.candidate);
    return {
      name,
      baselineVersion: validVersion(baseline.version),
      baselineTarball: hash(baseline.tarballSha256),
      candidateVersion: validVersion(candidate.version),
      compatible:
        baseline.name === name && Array.isArray(item?.breaking) && item.breaking.length === 0,
    };
  });
  const apiPassed =
    report.kind === "published-api" &&
    reportDigest === sha(report) &&
    apiPackages.every(
      (item) =>
        item.compatible && item.baselineVersion && item.baselineTarball && item.candidateVersion,
    );
  const { releaseId: _, ...body } = input;
  return {
    manifestDigest: sha(canonical(body)),
    frontend: hash(product.tarballSha256),
    apiBaseline: apiPassed ? reportDigest : null,
    apiPackages: apiPassed ? apiPackages : null,
    source:
      typeof product.source === "string" && /^[a-f0-9]{40}$/.test(product.source)
        ? product.source
        : null,
  };
}

export async function readArchive(
  readers: Readers,
  config: Environment,
  image: string | null,
  pkg: string,
  fixedDesign = false,
) {
  const raw =
    image && config.archive
      ? record(await readers.archive(config.archive, image, fixedDesign))
      : {};
  const inventory = manifest(raw, pkg);
  const valid = Boolean(
    image && raw.releaseId === image && inventory?.frontend && inventory.apiBaseline,
  );
  return {
    ...layer(
      valid ? "matched" : "unavailable",
      valid ? "archive inventory found" : "archive missing, unreadable or invalid",
    ),
    release: valid ? image : null,
    inventory: valid ? inventory : null,
  };
}

function approval(value: unknown) {
  return typeof value === "string" &&
    /^(?:KASE-[0-9]+|dep_[0-9a-f]{32}|approval_[0-9a-f]{32})$/.test(value)
    ? value
    : null;
}

export function scoped(value: unknown, scope: Scope, now: number) {
  const input = record(value);
  return (
    input.environment === scope.environment &&
    input.app === scope.app &&
    fresh(timestamp(input.observedAt), now)
  );
}

export async function readRelease(
  readers: Readers,
  scope: Scope,
  pkg: string,
  pods: Pod[],
  archives: Awaited<ReturnType<typeof readArchive>>[],
) {
  const current = archives[0];
  const [rawPointer, rawRuntime] = await Promise.all([
    readers.evidence(scope, "pointer"),
    readers.evidence(scope, "runtime"),
  ]);
  const pointer = record(rawPointer);
  const runtime = record(rawRuntime);
  const now = readers.now();
  let state = null;
  try {
    if (scoped(pointer, scope, now)) {
      const raw = record(pointer.pointer);
      const decoded = raw.schema === 1 ? migrateLegacy(raw, scope) : readPointer(raw, scope);
      state = {
        generation: decoded.generation,
        stable: decoded.stable,
        candidate: decoded.candidate,
        fallback: decoded.emergencyFallback,
        active: selectedRelease(decoded),
        hostFingerprints: decoded.hostFingerprint,
        approval: approval(decoded.approval),
        kill: decoded.kill,
      };
    }
  } catch {
    state = null;
  }
  const observed = rows(runtime.pods);
  const identities = pods.map((pod) => {
    const matches = observed.filter(
      (entry) => pod.uid && pod.image && entry.uid === pod.uid && entry.image === pod.image,
    );
    const item =
      matches.length === 1 &&
      pod.startedAt &&
      Date.parse(timestamp(runtime.observedAt) ?? "") >= Date.parse(pod.startedAt)
        ? matches[0]
        : undefined;
    const inventory = manifest(item?.manifest, pkg);
    return {
      pod: pod.name,
      image: pod.image,
      inventory,
      archivedManifest:
        archives.find((archive) => archive.release === pod.image)?.inventory?.manifestDigest ??
        null,
      hostFingerprint: hash(item?.hostFingerprint),
      generation: integer(item?.generation),
      active: item?.active === "b4" ? "b4" : hash(item?.active),
    };
  });
  const freshRuntime = scoped(runtime, scope, now);
  const complete =
    pods.length > 0 &&
    freshRuntime &&
    observed.length === pods.length &&
    identities.every(
      (item) =>
        item.inventory?.frontend &&
        item.inventory.apiBaseline &&
        item.archivedManifest &&
        item.hostFingerprint &&
        item.generation !== null &&
        item.active,
    );
  const hosts = [
    ...new Set(identities.flatMap((item) => (item.hostFingerprint ? [item.hostFingerprint] : []))),
  ].toSorted();
  const matched =
    state &&
    complete &&
    current?.inventory &&
    identities.every(
      (item) =>
        item.inventory?.manifestDigest === item.archivedManifest &&
        item.active === state.active &&
        item.generation === state.generation,
    ) &&
    (state.hostFingerprints.length > 0
      ? hosts.every((host) => state.hostFingerprints.includes(host))
      : state.active === "b4" &&
        identities.every((item) =>
          identities
            .filter((other) => item.image === other.image)
            .every((other) => item.hostFingerprint === other.hostFingerprint),
        ));
  const stale = [pointer, runtime].some(
    (item) =>
      item.environment === scope.environment &&
      item.app === scope.app &&
      Boolean(timestamp(item.observedAt)) &&
      !fresh(timestamp(item.observedAt), now),
  );
  return {
    ...layer(
      !state || !complete || !current?.inventory
        ? stale
          ? "stale"
          : "unavailable"
        : matched
          ? "matched"
          : "drift",
      !state || !complete || !current?.inventory
        ? "missing fresh scoped pointer or per-pod manifest evidence"
        : matched
          ? "runtime manifests and pointer match"
          : "pod manifest, host or pointer differs",
    ),
    pointer: state,
    frontend:
      state?.active === "b4" ? (current?.inventory?.frontend ?? null) : (state?.active ?? null),
    pointerAt: timestamp(pointer.observedAt),
    runtimeAt: timestamp(runtime.observedAt),
    hosts,
    pods: identities,
  };
}
