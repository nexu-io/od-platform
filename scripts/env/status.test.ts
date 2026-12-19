import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDirectory } from "../lib/temp-directory.ts";
import design from "../lib/design-gateway.json" with { type: "json" };
import { loadCatalog } from "./catalog.ts";
import { describe, expect, it } from "vitest";
import {
  advancePointer,
  initialPointer,
  readState,
} from "../../apps/gateway/src/pointers/model.ts";
import { MOTION_PRODUCT, MOTION_PACKAGE } from "../../registry/motion-delivery.ts";
import { collect, differences, statusExit } from "./status.ts";
import { promote } from "./promotion.ts";
import { readArchive, readRelease } from "./release.ts";
import { readWorkload } from "./workload.ts";
import { record, rows } from "./types.ts";
import type { Environment, Readers, Scope } from "./types.ts";

const image = "sha256:" + "a".repeat(64);
const oldImage = "sha256:" + "b".repeat(64);
const backendImage = "sha256:" + "c".repeat(64);
const bundle = "2".repeat(64);
const host = "4".repeat(64);
const now = Date.parse("2026-12-09T01:00:00Z");
const at = new Date(now - 1000).toISOString();
const staleAt = new Date(now - 16 * 60000).toISOString();
const gatewayApp = "app_gateway";
const backendApp = "app_backend";
const deploymentId = "dep_fixture";
const manifest: unknown = JSON.parse(
  readFileSync(new URL("fixtures/manifest.json", import.meta.url), "utf8"),
);
const config: Environment = {
  orbitApp: gatewayApp,
  orbitEnvironment: "test",
  context: "fixture",
  cluster: "fixture-test",
  namespace: "fixture",
  argo: "gateway",
  gateway: "gateway",
  url: "https://test.example",
  archive: { bucket: "fixture", region: "us-east-1" },
  apps: {
    [MOTION_PRODUCT]: {
      orbitApp: backendApp,
      argo: "api",
      workload: "api",
      package: MOTION_PACKAGE,
    },
  },
};

const prodConfig: Environment = {
  ...config,
  orbitEnvironment: "prod",
  context: "fixture-prod",
  cluster: "fixture-prod",
  url: "https://prod.example",
};
const stageConfig: Environment = {
  ...prodConfig,
  url: "https://staging.example",
  orbitTargetUrl: prodConfig.url,
};

type Options = {
  observedAt?: string;
  gatewayDigest?: string;
  gatewayRef?: string;
  gatewayBuild?: string;
  gatewaySource?: string;
  gatewayBuildUrl?: string;
  gatewayArtifact?: { kind?: string; digest?: string; tag?: string; uri?: string; scope?: string };
  drift?: boolean;
  rolling?: boolean;
  unavailable?: boolean;
  pointerMissing?: boolean;
  receiptGeneration?: number;
  missingArchive?: boolean;
  unconfigured?: boolean;
  badReceipt?: boolean;
  extraProduct?: boolean;
  argoDrift?: boolean;
  promotion?: unknown;
  badArchiveDigest?: string;
  badContractDigest?: string;
  malformedArtifact?: boolean;
  paged?: boolean;
  trailingSlash?: boolean;
};

const metadata = (name: string) => ({
  name,
  uid: name + "-uid",
  namespace: "fixture",
  generation: 1,
});
const container = (name: string, digest: string) => ({
  name,
  image: "registry.example/fixture@" + digest,
});
const owner = (kind: string, uid: string) => [{ kind, uid, controller: true }];

function fakeReaders(environment: string, options: Options = {}, override?: Environment): Readers {
  const gw = options.gatewayDigest ?? image;
  const scope = { environment, app: MOTION_PRODUCT };
  const entity =
    override ??
    (environment === "test" ? config : environment === "staging" ? stageConfig : prodConfig);
  const orbitEnvironment = entity.orbitEnvironment;
  const observedAt = options.observedAt ?? at;
  return {
    now: () => now,
    async orbit(args) {
      const app = args[2];
      const isBackend = app === backendApp;
      const digest = isBackend ? backendImage : gw;
      const rid = isBackend ? "rel_backend" : "rel_gateway";
      if (args[0] === "apps" && args[1] === "get")
        return {
          app: { id: app },
          targets: [
            {
              environment_id: orbitEnvironment,
              config_json: {
                namespace: "fixture",
                cluster: entity.cluster,
                url: (entity.orbitTargetUrl ?? entity.url) + (options.trailingSlash ? "/" : ""),
              },
            },
          ],
          observations: options.unconfigured
            ? []
            : [
                {
                  app_id: app,
                  environment_id: orbitEnvironment,
                  health: "healthy",
                  observed_at: observedAt,
                  observed_digest: digest,
                  release_id: rid,
                },
              ],
        };
      if (args[0] === "apps")
        return {
          items: options.unconfigured
            ? []
            : [
                {
                  generation: 1,
                  deployment_id: isBackend ? "dep_backend" : deploymentId,
                  release_id: rid,
                },
              ],
        };
      if (args[0] === "deployments") {
        const backend = args[2] === "dep_backend";
        return {
          deployment: {
            id: args[2],
            release_id: backend ? "rel_backend" : "rel_gateway",
            app_id: backend ? backendApp : entity.orbitApp,
            environment_id: orbitEnvironment,
            status: "succeeded",
          },
        };
      }
      if (options.paged && args.includes("offset=0")) {
        return {
          items: Array.from({ length: 100 }, (_, i) => ({ id: "rel_old_" + i, app_id: app })),
        };
      }
      return {
        items: [
          {
            id: rid,
            app_id: app,
            digest,
            available: 1,
            test_verified: 1,
            source_ref: isBackend ? undefined : options.gatewayRef,
            build_id: isBackend ? undefined : options.gatewayBuild,
            source_sha: isBackend ? undefined : options.gatewaySource,
            build_url: isBackend ? undefined : options.gatewayBuildUrl,
            artifact_json: options.malformedArtifact
              ? ""
              : {
                  images: { api: { digest: backendImage } },
                  ...(!isBackend && options.gatewayArtifact),
                },
          },
        ],
      };
    },
    async kube(_config, _namespace, args) {
      const workload = args[1] ?? "";
      const backend = workload === "api";
      const d = backend ? backendImage : options.drift ? oldImage : gw;
      if (options.unavailable) return null;
      if (args[0] === "application")
        return {
          metadata: {
            name: workload,
            annotations: { "orbit.powerformer.net/generation": options.argoDrift ? "0" : "1" },
          },
          spec: {
            destination: { namespace: "fixture" },
            sources: [
              {
                helm: {
                  valuesObject: backend
                    ? { images: { api: { digest: backendImage } } }
                    : { image: { digest: gw } },
                },
              },
            ],
          },
          status: {
            summary: { images: [backend ? backendImage : gw] },
            reconciledAt: at,
            sync: { status: "Synced" },
            health: { status: "Healthy" },
          },
        };
      if (args[0] === "deployment")
        return {
          metadata: metadata(workload),
          spec: { replicas: 1, template: { spec: { containers: [container(workload, d)] } } },
          status: {
            observedGeneration: 1,
            updatedReplicas: 1,
            readyReplicas: options.rolling && !backend ? 0 : 1,
            availableReplicas: 1,
          },
        };
      if (args[0] === "replicasets")
        return {
          items: ["gateway", "api"].map((name) => ({
            metadata: { uid: name + "-rs", ownerReferences: owner("Deployment", name + "-uid") },
          })),
        };
      return {
        items: ["gateway", "api"].map((name) => {
          const digest = name === "api" ? backendImage : options.drift ? oldImage : gw;
          return {
            metadata: {
              ...metadata(name + "-pod"),
              ownerReferences: owner("ReplicaSet", name + "-rs"),
            },
            spec: { containers: [container(name, digest)] },
            status: {
              conditions: [{ type: "Ready", status: "True" }],
              containerStatuses: [
                {
                  name,
                  imageID: "repository@" + digest,
                  ready: true,
                  state: { running: { startedAt: at } },
                },
              ],
            },
          };
        }),
      };
    },
    header: async () => gw,
    registry: async () => ({
      products: [
        { name: MOTION_PRODUCT },
        ...(options.extraProduct ? [{ name: "fixture-extra" }] : []),
      ],
    }),
    archive: async (_config, digest) =>
      options.missingArchive
        ? null
        : {
            ...(manifest as object),
            releaseId: digest,
            ...(options.badArchiveDigest === digest ? { products: {} } : {}),
            ...(options.badContractDigest === digest ? { contractReport: image } : {}),
          },
    async evidence(_scope, name) {
      if (name === "pointer")
        return options.pointerMissing
          ? null
          : { ...scope, observedAt: at, pointer: initialPointer(scope) };
      if (name === "promotion") return options.promotion ?? null;
      return {
        ...scope,
        observedAt: at,
        pods: [
          {
            uid: options.badReceipt ? "wrong-pod" : "gateway-pod-uid",
            image: options.drift ? oldImage : gw,
            manifest,
            hostFingerprint: host,
            generation: options.receiptGeneration ?? 0,
            active: "b4",
          },
        ],
      };
    },
  };
}

const scope = (environment = "test"): Scope => ({ environment, app: MOTION_PRODUCT });

const fixedConfig = { ...config, orbitApp: design.appId, url: "https://" + design.host };
const fixedReceipt = {
  gatewayRef: "refs/heads/feat/design-gateway",
  gatewaySource: design.source,
  gatewayBuild: "nexu-io/od-platform:42.1:test-only",
  gatewayBuildUrl: "https://github.com/nexu-io/od-platform/actions/runs/42",
  gatewayArtifact: {
    kind: "container",
    digest: image,
    uri: "ghcr.io/nexu-io/od-platform-gateway@" + image,
  },
};

describe("environment status", () => {
  it.each([true, false])(
    "checks a draining Pod against its own Design receipt (valid %s)",
    async (valid) => {
      const base = fakeReaders("test", { paged: true }, fixedConfig);
      const archiveReads: [string, boolean][] = [];
      const readers: Readers = {
        ...base,
        async orbit(args) {
          const response = await base.orbit(args);
          if (args[0] !== "releases" || args[2] !== design.appId || args.includes("offset=0"))
            return response;
          return {
            items: [
              ...rows(record(response).items),
              {
                id: "rel_design",
                app_id: design.appId,
                digest: oldImage,
                source_ref: fixedReceipt.gatewayRef,
                source_sha: valid ? design.source : "a".repeat(40),
                build_id: fixedReceipt.gatewayBuild,
                build_url: fixedReceipt.gatewayBuildUrl,
                artifact_json: {
                  ...fixedReceipt.gatewayArtifact,
                  digest: oldImage,
                  uri: "ghcr.io/nexu-io/od-platform-gateway@" + oldImage,
                },
              },
            ],
          };
        },
        async kube(c, n, args) {
          const response = await base.kube(c, n, args);
          if (args[0] !== "pods") return response;
          const items = rows(record(response).items);
          const previous = JSON.parse(JSON.stringify(items[0]).replaceAll(image, oldImage));
          previous.metadata = {
            ...previous.metadata,
            name: "draining",
            uid: "draining",
            deletionTimestamp: at,
          };
          return { items: [...items, previous] };
        },
        async evidence(s, name) {
          const response = await base.evidence(s, name);
          if (name !== "runtime") return response;
          const pods = rows(record(response).pods);
          return {
            ...record(response),
            pods: [...pods, { ...pods[0], uid: "draining", image: oldImage }],
          };
        },
        async archive(c, d, isolated) {
          archiveReads.push([d, isolated]);
          return isolated === (d === oldImage) ? base.archive(c, d, isolated) : null;
        },
      };
      const result = await collect(readers, scope(), fixedConfig);
      expect(archiveReads).toEqual([
        [image, false],
        [oldImage, valid],
      ]);
      expect(result.evidence?.release.state).toBe(valid ? "matched" : "unavailable");
      expect(result.state).toBe(valid ? "rolling" : "unavailable");
    },
  );

  it("checks the fixed public registry separately from backend coverage", async () => {
    const catalog = loadCatalog("scripts/env/catalog.json");
    const settings = { ...fixedConfig, registryScopes: catalog.test!.registryScopes! };
    const base = fakeReaders("test", fixedReceipt, settings);
    for (const [names, state] of [
      [["game", "motion"], "matched"],
      [["game", "motion", "design"], "matched"],
      [["motion"], "drift"],
      [["game", "design"], "drift"],
      [["motion", "game", "extra"], "drift"],
      [["motion", "game", "game"], "unavailable"],
    ] as const) {
      const readers = {
        ...base,
        registry: async () => ({ products: names.map((name) => ({ name })) }),
      };
      const result = await collect(readers, scope(), settings);
      expect(result.evidence?.products.state).toBe(state);
      expect(result).toMatchObject({
        coveredApps: state === "matched" ? [...names].toSorted() : [],
      });
      expect((await collect(readers, { ...scope(), app: "game" }, settings)).state).toBe(
        "unconfigured",
      );
    }
  });

  it("recognizes only the exact internal fixed Test service behind the public probe", async () => {
    const settings = loadCatalog("scripts/env/catalog.json").test!;
    const base = fakeReaders("test", fixedReceipt, settings);
    const service = "http://od-platform-gateway.openmotion.svc.cluster.local";
    for (const url of [service, service + ".other", service + "/admin", "http://" + design.host]) {
      const readers: Readers = {
        ...base,
        async orbit(args) {
          const response = await base.orbit(args);
          if (args[0] !== "apps" || args[1] !== "get") return response;
          return {
            ...record(response),
            targets: [
              {
                environment_id: "test",
                config_json: { namespace: settings.namespace, cluster: settings.cluster, url },
              },
            ],
          };
        },
      };
      const result = await collect(readers, scope(), settings);
      expect(result.evidence?.orbit.state).toBe(url === service ? "matched" : "drift");
    }
  });

  it("rejects catalog scopes that omit a backend or repeat a product", () => {
    using temp = tempDirectory("registry-scope-");
    const path = join(temp.path, "catalog.json");
    for (const registryScopes of [[], [["game"]], [["motion", "motion"]], [["motion", null]]]) {
      writeFileSync(
        path,
        JSON.stringify({ schema: 1, environments: { test: { ...config, registryScopes } } }),
      );
      expect(() => loadCatalog(path)).toThrow("invalid");
    }
  });

  it("reads only the isolated archive for the exact fixed Design receipt and blocks promotion", async () => {
    const readers = fakeReaders("test", fixedReceipt, fixedConfig);
    const archive = readers.archive;
    const calls: boolean[] = [];
    readers.archive = (settings, digest, isolated) => {
      calls.push(isolated);
      return archive(settings, digest, isolated);
    };
    const source = await collect(readers, scope(), fixedConfig);
    expect(source.state).toBe("matched");
    expect(source.evidence?.orbit.fixedDesign).toBe(true);
    expect(calls).toEqual([true]);
    const staging = { ...stageConfig, orbitApp: design.appId };
    const next = fakeReaders("staging", { gatewayDigest: oldImage }, staging);
    const target = await collect(next, scope("staging"), staging);
    const result = await promote(
      next,
      scope("staging"),
      source,
      target,
      fixedConfig,
      staging,
      image,
    );
    expect(result.checks.scope).toBe(false);
    expect(result.canPromote).toBe(false);
    expect(result.exitCode).toBe(1);
    const missing = fakeReaders("test", { ...fixedReceipt, missingArchive: true }, fixedConfig);
    expect((await collect(missing, scope(), fixedConfig)).state).toBe("unavailable");
  });

  it("rejects a fixed Design receipt outside its target or with conflicting provenance", async () => {
    for (const env of [
      { ...fixedConfig, orbitEnvironment: "prod" },
      { ...fixedConfig, orbitApp: gatewayApp },
      { ...fixedConfig, url: config.url },
      { ...fixedConfig, orbitApp: "app_c9df48f012a94294ae96abc09badf1c5" },
    ]) {
      const result = await collect(fakeReaders("test", fixedReceipt, env), scope(), env);
      expect(result.evidence?.orbit.state).toBe("drift");
    }
    for (const patch of [
      { gatewayRef: "refs/heads/main" },
      { gatewaySource: "f".repeat(40) },
      { gatewayBuild: "other:42.1:test-only" },
      { gatewayBuild: "nexu-io/od-platform:42.0:test-only" },
      { gatewayBuildUrl: fixedReceipt.gatewayBuildUrl + "1" },
      ...[
        { digest: oldImage },
        { kind: "other" },
        { uri: "other@" + image },
        { tag: "test-only-other" },
        { scope: "other" },
      ].map((change) => ({ gatewayArtifact: { ...fixedReceipt.gatewayArtifact, ...change } })),
    ]) {
      const readers = fakeReaders("test", { ...fixedReceipt, ...patch }, fixedConfig);
      expect((await collect(readers, scope(), fixedConfig)).evidence?.orbit.state).toBe("drift");
    }
  });

  it.each([
    ["test", "rehearsal/latest-only"],
    ["prod", "hotfix/contest-only"],
    ["prod", "nested/feat/site-merge-shell"],
  ])("keeps ordinary %s branch %s matched", async (env, ref) => {
    const readers = fakeReaders(env, {
      gatewayRef: "refs/heads/" + ref,
      gatewayBuild: "nexu-io/od-platform:74.1",
    });
    const result = await collect(readers, scope(env), env === "test" ? config : prodConfig);
    expect(result.state).toBe("matched");
  });

  it.each([
    [{ gatewayBuild: "repo:42.2:test-only:other" }, "matched"],
    [
      {
        gatewayArtifact: {
          scope: "test-only-extra",
          tag: "latest-only",
          uri: "registry:5000/test-only-app/gateway:contest-only",
        },
      },
      "matched",
    ],
    [{ gatewayArtifact: { scope: "test-only" } }, "drift"],
    [{ gatewayArtifact: { tag: "test-only-branch-abc" } }, "drift"],
    [
      { gatewayArtifact: { uri: "registry:5000/org/gateway:test-only-branch-abc@" + image } },
      "drift",
    ],
  ] as const)("recognizes scoped Test-only evidence in %j", async (options, state) => {
    expect((await collect(fakeReaders("prod", options), scope("prod"), prodConfig)).state).toBe(
      state,
    );
  });

  it("matches independently observed versions and records pairwise differences", async () => {
    const a = await collect(fakeReaders("test"), scope(), config);
    const b = await collect(
      fakeReaders("staging", { gatewayDigest: oldImage }),
      scope("staging"),
      stageConfig,
    );
    expect(a.state).toBe("matched");
    expect(a.evidence?.gateway.pods).toHaveLength(1);
    expect(a.evidence?.release.frontend).toBe(bundle);
    expect(statusExit([a, b], true)).toBe(0);
    expect(differences([a, b])[0]?.fields).toContainEqual({
      field: "gateway",
      source: image,
      target: oldImage,
      state: "different",
    });
  });

  it.each([
    [{ drift: true }, "drift", 1],
    [{ extraProduct: true }, "drift", 1],
    [{ argoDrift: true }, "drift", 1],
    [{ rolling: true }, "rolling", 1],
    [{ observedAt: staleAt }, "stale", 2],
    [{ unavailable: true }, "unavailable", 2],
    [{ pointerMissing: true }, "unavailable", 2],
    [{ receiptGeneration: 1 }, "drift", 1],
    [{ badReceipt: true }, "unavailable", 2],
    [{ missingArchive: true }, "unavailable", 2],
    [{ unconfigured: true }, "unconfigured", 2],
  ] as const)("classifies %j as %s", async (options, state, code) => {
    const result = await collect(fakeReaders("test", options), scope(), config);
    expect(result.state).toBe(state);
    expect(statusExit([result], true)).toBe(code);
    expect(statusExit([result], false)).toBe(code === 1 ? 0 : code);
  });

  it("allows an explicitly configured distinct probe host for the same Orbit target", async () => {
    const result = await collect(fakeReaders("staging"), scope("staging"), stageConfig);
    expect(result.state).toBe("matched");
  });

  it("rejects invalid configured backend digests", () => {
    using temp = tempDirectory("od-env-catalog-");
    const path = join(temp.path, "catalog.json");
    writeFileSync(
      path,
      JSON.stringify({
        schema: 1,
        environments: {
          test: {
            ...config,
            apps: { [MOTION_PRODUCT]: { ...config.apps[MOTION_PRODUCT], expectedDigest: "bad" } },
          },
        },
      }),
    );
    expect(() => loadCatalog(path)).toThrow("invalid catalog digest");
  });

  it("paginates releases and normalizes the target URL", async () => {
    const result = await collect(
      fakeReaders("test", { paged: true, trailingSlash: true }),
      scope(),
      config,
    );
    expect(result.state).toBe("matched");
    expect(result.evidence?.orbit.release).toBe("rel_gateway");
  });

  it("keeps partial digest evidence for malformed Orbit artifacts", async () => {
    const result = await collect(fakeReaders("test", { malformedArtifact: true }), scope(), config);
    expect(result.state).toBe("unavailable");
    expect(result.evidence?.orbit.desired).toBe(image);
    expect(result.evidence?.backend.expected).toBeNull();
  });

  it("never compares stale or missing runtime evidence as matching", async () => {
    const a = await collect(
      fakeReaders("test", { pointerMissing: true, observedAt: staleAt }),
      scope(),
      config,
    );
    const b = await collect(
      fakeReaders("staging", { pointerMissing: true, observedAt: staleAt }),
      scope("staging"),
      stageConfig,
    );
    const fields = differences([a, b])[0]?.fields;
    for (const field of ["gateway", "hostFingerprints", "generation", "frontend"]) {
      expect(fields?.find((item) => item.field === field)?.state).toBe("unavailable");
    }
  });

  it("prioritizes missing desired identity over rolling", async () => {
    const result = await readWorkload(
      fakeReaders("test", { rolling: true }),
      config,
      "gateway",
      "gateway",
      null,
    );
    expect(result.state).toBe("unavailable");
  });

  it("accepts live hosts as a subset of the approved N/N-1 pointer cohort", async () => {
    const env = scope();
    const current = initialPointer(env);
    const graph = "7".repeat(64);
    const next = advancePointer(
      current,
      0,
      {
        ...readState(current),
        stable: graph,
        hostFingerprint: [host, "8".repeat(64)],
        approval: "KASE-1",
      },
      { source: "release", actor: "fixture", reason: "fixture", at },
    );
    const base = fakeReaders("test");
    const readers: Readers = {
      ...base,
      async evidence(s, name) {
        if (name === "pointer") return { ...env, observedAt: at, pointer: next };
        const runtime = record(await base.evidence(s, name));
        return {
          ...runtime,
          pods: [{ ...record((runtime.pods as unknown[])[0]), generation: 1, active: graph }],
        };
      },
    };
    const result = await collect(readers, env, config);
    expect(result.state).toBe("matched");
    expect(result.evidence?.release.hosts).toEqual([host]);
    expect(result.evidence?.release.pointer?.hostFingerprints).toHaveLength(2);
  });

  it("rejects conflicting B4 host fingerprints for the same image", async () => {
    const base = fakeReaders("test");
    const runtime = record(await base.evidence(scope(), "runtime"));
    const entry = record((runtime.pods as unknown[])[0]);
    const workload = await readWorkload(base, config, "gateway", "gateway", image);
    const pod = workload.pods[0]!;
    const readers: Readers = {
      ...base,
      evidence: async (s, name) =>
        name === "runtime"
          ? {
              ...runtime,
              pods: [entry, { ...entry, uid: "second-pod", hostFingerprint: "8".repeat(64) }],
            }
          : base.evidence(s, name),
    };
    const archived = await readArchive(readers, config, image, MOTION_PACKAGE);
    const result = await readRelease(
      readers,
      scope(),
      MOTION_PACKAGE,
      [pod, { ...pod, uid: "second-pod", name: "second-pod" }],
      [archived],
    );
    expect(result.state).toBe("drift");
  });

  it("does not assume staging aliases prod or print provider payloads", async () => {
    const result = await collect(fakeReaders("staging"), scope("staging"), null);
    expect(result.state).toBe("unconfigured");
    expect(JSON.stringify(result)).not.toContain("registry.example");
    expect(
      (await collect(fakeReaders("test"), { environment: "test", app: "constructor" }, config))
        .state,
    ).toBe("unconfigured");
  });
});

function promotionReceipt(
  before: Awaited<ReturnType<typeof promote>>,
  from = "test",
  to = "staging",
) {
  return {
    ...scope(to),
    observedAt: at,
    from,
    digest: image,
    source: before.source,
    target: before.target,
    retained: [],
    matrix: [{ host, graph: bundle, backend: backendImage, result: "pass", reference: "KASE-1" }],
    gates: Object.fromEntries(
      before.gates.map(({ gate }) => [gate, { result: "pass", reference: "KASE-1" }]),
    ),
    versionIndex: image,
    backendBaseline: backendImage,
    kase: "KASE-1",
    approval: "KASE-2",
    restore: "KASE-3",
  };
}

describe("gateway promotion", () => {
  it("fails closed without scoped evidence, and allows only a fully bound gate receipt", async () => {
    const source = await collect(fakeReaders("test"), scope(), config);
    const target = await collect(
      fakeReaders("staging", { gatewayDigest: oldImage }),
      scope("staging"),
      stageConfig,
    );
    const before = await promote(
      fakeReaders("staging"),
      scope("staging"),
      source,
      target,
      config,
      stageConfig,
      image,
    );
    expect(before.exitCode).toBe(2);
    expect(before.canPromote).toBe(false);
    const receipt = promotionReceipt(before);
    const check = async (promotion: unknown, options: Options = {}, destination = stageConfig) =>
      promote(
        fakeReaders("staging", { ...options, promotion }),
        scope("staging"),
        source,
        target,
        config,
        destination,
        image,
      );
    const result = await check(receipt);
    expect(result.canPromote).toBe(true);
    expect(result.exitCode).toBe(0);
    expect((await check(receipt, {}, config)).checks.topology).toBe(false);
    const advisory = await check({ ...receipt, shadow: "fail", symbols: "warn" });
    expect(advisory.canPromote).toBe(true);
    expect(advisory.advisory).toEqual({ shadow: "fail", symbols: "warn" });
    const retained = [
      {
        gateway: oldImage,
        host,
        graph: bundle,
        kind: "b4",
        manifest: before.target.manifest,
        reference: "KASE-4",
      },
    ];
    expect((await check({ ...receipt, retained })).canPromote).toBe(true);
    expect(
      (await check({ ...receipt, retained }, { badContractDigest: oldImage })).canPromote,
    ).toBe(false);
    expect((await check({ ...receipt, retained }, { badArchiveDigest: oldImage })).canPromote).toBe(
      false,
    );
    expect(
      (await check({ ...receipt, retained: [{ ...retained[0], manifest: image }] })).canPromote,
    ).toBe(false);
    expect(
      (await check({ ...receipt, retained: [{ ...retained[0], graph: "8".repeat(64) }] }))
        .canPromote,
    ).toBe(false);

    expect((await check({ ...receipt, observedAt: staleAt })).canPromote).toBe(false);
    expect(
      (await check({ ...receipt, target: { ...receipt.target, generation: 3 } })).canPromote,
    ).toBe(false);
    expect((await check({ ...receipt, matrix: [] })).canPromote).toBe(false);
    expect(
      (await check({ ...receipt, matrix: [...receipt.matrix, ...receipt.matrix] })).canPromote,
    ).toBe(false);
    expect((await check({ ...receipt, gates: {} })).canPromote).toBe(false);
    expect((await check({ ...receipt, approval: "not-an-approval" })).canPromote).toBe(false);
    expect((await check({ ...receipt, retained: [{ host, graph: bundle }] })).canPromote).toBe(
      false,
    );
  });
  it("does not let staging alias the production probe, even with matching digests and receipts", async () => {
    const source = await collect(fakeReaders("staging"), scope("staging"), stageConfig);
    const target = await collect(fakeReaders("prod"), scope("prod"), prodConfig);
    const before = await promote(
      fakeReaders("prod"),
      scope("prod"),
      source,
      target,
      stageConfig,
      prodConfig,
      image,
    );
    const receipt = {
      ...promotionReceipt(before, "staging", "prod"),
      retained: [
        {
          gateway: oldImage,
          host,
          graph: bundle,
          kind: "b4",
          manifest: before.target.manifest,
          reference: "KASE-4",
        },
      ],
    };
    const readers = fakeReaders("prod", { promotion: receipt });
    expect(
      (await promote(readers, scope("prod"), source, target, stageConfig, prodConfig, image))
        .canPromote,
    ).toBe(true);
    const candidateFor = async (options: Options) => {
      const candidate = await collect(
        fakeReaders("staging", options),
        scope("staging"),
        stageConfig,
      );
      return promote(readers, scope("prod"), candidate, target, stageConfig, prodConfig, image);
    };
    for (const gatewayRef of ["refs/heads/main", "refs/heads/rehearsal/other"])
      expect((await candidateFor({ gatewayRef })).canPromote).toBe(true);
    for (const options of [
      { gatewayRef: "refs/heads/feat/site-merge-shell" },
      { gatewayRef: "refs/heads/integration/next", gatewayBuild: "repo:42.2:test-only" },
    ])
      expect(await candidateFor(options)).toMatchObject({
        sourceState: "drift",
        canPromote: false,
      });
    const aliased = await promote(
      readers,
      scope("prod"),
      source,
      target,
      prodConfig,
      prodConfig,
      image,
    );
    expect(aliased.checks.topology).toBe(false);
    expect(aliased.exitCode).toBe(1);
  });
});
