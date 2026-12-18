import { productionTarget } from "./production-release.ts";
import { isProductRoute, productBasePath } from "@opendesignai/contracts";
import {
  motionReleaseBase,
  releaseScriptId,
  releaseEntry,
  MOTION_PRODUCT,
  type MotionDocumentRelease,
  type SharedSpecifier,
} from "../../../registry/motion-delivery.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import type { Redirect } from "../../../registry/shell-routes.ts";
import { legacySettingsLocation } from "../../../registry/sections.ts";
import { activeMotion, resolveMotion, type ReleaseMetadataReader } from "./motion-store.ts";
import type { CurrentPointerReader } from "./pointers/dynamo.ts";
import { refreshingPointer, unavailablePointer } from "./pointers/refresh.ts";
import {
  hasCandidate,
  selectedAccountRelease,
  selectedRelease,
  type DocumentAudience,
} from "./pointers/model.ts";
import type { PublishedRegistry } from "./registry.ts";

const EXPLORE_SHARED_HINTS: readonly SharedSpecifier[] = [
  "react-router",
  "@opendesignai/shell-sdk/react",
  "react-dom",
];

export function motionStartupReader(
  store: string | ReleaseMetadataReader,
  shell: string,
  registry: PublishedRegistry,
  pointer?: CurrentPointerReader,
  app: string = MOTION_PRODUCT,
  expectedEnvironment?: string,
  image?: string,
  accountRollout = false,
) {
  const service = registry.services?.product;
  const testMotion = !expectedEnvironment && app === MOTION_PRODUCT && typeof store !== "string";
  const scope = testMotion ? "Test" : expectedEnvironment === "prod" ? "Production" : "Staging";
  const read =
    pointer &&
    refreshingPointer(
      pointer,
      async (current) => {
        if (
          current.app !== app ||
          (testMotion && (current.environment !== "test" || !current.generation)) ||
          (expectedEnvironment && current.environment !== expectedEnvironment)
        )
          throw new Error("App pointer identity mismatch");
        if (
          (expectedEnvironment || testMotion) &&
          [current.stable, current.candidate, current.emergencyFallback].includes("b4")
        )
          throw new Error(`${scope} requires immutable App targets`);
        const load = async (version: string, hostFingerprint = current.hostFingerprint) => {
          const graph = await resolveMotion(store, shell, service, {
            version,
            hostFingerprint,
            app,
          });
          if (
            expectedEnvironment &&
            (!graph || graph.release.hostFingerprint !== graph.host.fingerprint)
          )
            throw new Error(`${scope} graph host fingerprint mismatch`);
          return graph && { ...graph, generation: current.generation };
        };
        if (expectedEnvironment === "prod") {
          const target = productionTarget(current, image ?? "");
          const fingerprints = [target.fingerprint];
          const [baseline, candidate] = await Promise.all([
            load(target.version, fingerprints),
            !current.kill && current.weight > 0 && current.weight < 100
              ? load(target.candidate, fingerprints)
              : undefined,
          ]);
          return {
            current,
            baseline,
            candidate: candidate && { graph: candidate },
            fallback: undefined,
          };
        }
        const baseline = await load(selectedRelease(current));
        const optionalGraph = async (version: string) => {
          try {
            return { graph: await load(version) };
          } catch {
            console.warn("od-platform gateway: optional release graph unavailable");
            return undefined;
          }
        };
        const candidate =
          hasCandidate(current) && current.candidate ? optionalGraph(current.candidate) : undefined;
        const fallback =
          app === MOTION_PRODUCT && (hasCandidate(current) || current.kill)
            ? current.kill || current.emergencyFallback === current.stable
              ? { graph: baseline }
              : optionalGraph(current.emergencyFallback)
            : undefined;
        const [validatedCandidate, validatedFallback] = await Promise.all([candidate, fallback]);
        return { current, baseline, candidate: validatedCandidate, fallback: validatedFallback };
      },
      undefined,
      // A stalled sibling must finish waiting before the healthy snapshot expires.
      expectedEnvironment === "prod" ? 4000 : undefined,
    );
  if (read) {
    return async (audience?: () => Promise<DocumentAudience | undefined>) => {
      const initial = await read.get();
      const context =
        initial.status === "ready" &&
        initial.value.candidate &&
        audience &&
        (!accountRollout ||
          (initial.value.current.weight < 100 && !initial.value.current.rules.length))
          ? await audience()
          : undefined;
      return () => {
        const snapshot = read.peek();
        if (snapshot.status === "stale") {
          const { fallback } = snapshot.value;
          return fallback ? fallback.graph : unavailablePointer;
        }
        if (snapshot.status !== "ready") {
          const pending = app === GAME_PRODUCT && read.pendingReplacement();
          if (pending) return { ...unavailablePointer, pending };
          return unavailablePointer;
        }
        const { current, baseline, candidate } = snapshot.value;
        if (!candidate) return baseline;
        const version = accountRollout
          ? selectedAccountRelease(current, context)
          : selectedRelease(
              current,
              context && "statisticsConsent" in context ? context : undefined,
            );
        return version === current.candidate ? candidate.graph : baseline;
      };
    };
  }
  if (typeof store !== "string")
    throw new Error("Archive delivery requires an explicit pointer reader");
  return async (_audience?: () => Promise<DocumentAudience | undefined>) => {
    const snapshot = await activeMotion(store, shell, service);
    return () => snapshot;
  };
}

export type MotionStartupReader = ReturnType<typeof motionStartupReader>;

export function motionDocumentHead(
  snapshot: ReturnType<Awaited<ReturnType<MotionStartupReader>>>,
  registry: PublishedRegistry,
  location: URL,
  redirect: Redirect | null,
  app: string,
  target: string | undefined,
) {
  if (!snapshot) return;
  if ("mismatch" in snapshot) {
    return "mismatch" as const;
  }
  const { release, host } = snapshot;
  const prefix = registry.shellAssetPrefix ?? "";
  const base = prefix + motionReleaseBase(release.version, app);
  const url = (file: string) => base + file;
  const map = {
    imports: { [releaseEntry(app)]: url(release.entry) },
    scopes: {
      [base]: Object.fromEntries(
        Object.entries(host.imports).map(([name, asset]) => [name, prefix + asset.url]),
      ),
    },
  };
  const config: MotionDocumentRelease & { generation?: number } = {
    version: release.version,
    manifest: release.manifest,
    styles: release.entryStyles.map(url),
    ...("generation" in snapshot &&
      typeof snapshot.generation === "number" && { generation: snapshot.generation }),
  };
  const atHome = /^\/+$/u.test(location.pathname) && !legacySettingsLocation(location);
  const basePath = productBasePath(app);
  const home = isProductRoute(app, registry.home?.split(/[?#]/, 1)[0] ?? "")
    ? registry.home
    : basePath;
  const destination = redirect?.to ?? (atHome ? home : undefined);
  const path = destination ? new URL(destination, location).pathname : location.pathname;
  const inApp = target === app;
  const route = path.split("/")[2] || "explore";
  const graph =
    release.routes[
      app === MOTION_PRODUCT && (route === "explore" || route === "editor") ? route : "default"
    ];

  const preload = new Set(inApp ? graph.preload.map(url) : []);
  if (
    app === MOTION_PRODUCT &&
    inApp &&
    host.startup &&
    (route === "explore" || route === "editor")
  ) {
    for (const { names, url: href } of host.startup) {
      if (names.some((name) => Object.hasOwn(release.shared, name))) preload.add(prefix + href);
    }
    if (route === "explore" && graph.modules.length <= graph.preload.length + 2) {
      for (const file of graph.modules) preload.add(url(file));
    }
  } else if (app === MOTION_PRODUCT && inApp && route === "explore") {
    for (const name of EXPLORE_SHARED_HINTS) {
      const { url: href } = host.imports[name];
      if (Object.hasOwn(release.shared, name)) preload.add(prefix + href);
    }
  }

  return {
    map,
    configId: releaseScriptId(app),
    app,
    config,
    preload: [...preload],
    styles: inApp ? graph.styles.slice(0, 2).map(url) : [],
    loading: inApp ? release.manifest.od.app?.loading : undefined,
  };
}

export function withImportMapHash(name: string, policy: string, hash?: string): string {
  if (!hash || !/^content-security-policy(?:-report-only)?$/i.test(name)) return policy;
  return policy
    .split(",")
    .map((item) => authorizeImportMap(item.trim(), hash))
    .join(", ");
}

function authorizeImportMap(policy: string, hash: string) {
  const directives = policy
    .split(";")
    .map((directive) => directive.trim())
    .filter(Boolean);
  const index = ["script-src-elem", "script-src", "default-src"]
    .map((key) =>
      directives.findIndex((directive) => directive.split(/\s+/, 1)[0]?.toLowerCase() === key),
    )
    .find((i) => i !== -1);
  if (index === undefined) return policy;
  const [nameOfDirective, ...sources] = (directives[index] ?? "").split(/\s+/);
  const needsScriptSrc = nameOfDirective?.toLowerCase() === "default-src";
  const hasNonceOrHash = sources.some((source) => /^'(?:nonce-|sha(?:256|384|512)-)/i.test(source));
  if (
    sources.includes("'unsafe-inline'") &&
    !hasNonceOrHash &&
    !sources.includes("'strict-dynamic'")
  ) {
    return policy;
  }
  const updated = [
    needsScriptSrc ? "script-src" : nameOfDirective,
    ...sources.filter((source) => source !== "'none'"),
    `'sha256-${hash}'`,
  ].join(" ");
  if (needsScriptSrc) directives.push(updated);
  else directives[index] = updated;
  return directives.join("; ");
}
