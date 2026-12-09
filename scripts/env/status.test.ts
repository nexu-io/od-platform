import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initialPointer } from "../../apps/gateway/src/pointers/model.ts";
import { MOTION_PRODUCT, MOTION_PACKAGE } from "../../registry/motion-delivery.ts";
import { collect, differences, statusExit } from "./status.ts";
import { promote } from "./promotion.ts";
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

type Options = {
  observedAt?: string;
  gatewayDigest?: string;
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

function fakeReaders(environment: string, options: Options = {}): Readers {
  const gw = options.gatewayDigest ?? image;
  const scope = { environment, app: MOTION_PRODUCT };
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
            { environment_id: "test", config_json: { namespace: "fixture", url: config.url } },
          ],
          observations: options.unconfigured
            ? []
            : [
                {
                  app_id: app,
                  environment_id: "test",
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
            app_id: backend ? backendApp : gatewayApp,
            environment_id: "test",
            status: "succeeded",
          },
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
            artifact_json: { images: { api: { digest: backendImage } } },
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
      options.missingArchive ? null : { ...(manifest as object), releaseId: digest },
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

describe("environment status", () => {
  it("matches independently observed versions and records pairwise differences", async () => {
    const a = await collect(fakeReaders("test"), scope(), config);
    const b = await collect(
      fakeReaders("staging", { gatewayDigest: oldImage }),
      scope("staging"),
      config,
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
    const result = await collect(fakeReaders("staging"), scope("staging"), {
      ...config,
      url: "https://staging.example",
      orbitTargetUrl: config.url,
    });
    expect(result.state).toBe("matched");
  });

  it("does not assume staging aliases prod or print provider payloads", async () => {
    const result = await collect(fakeReaders("staging"), scope("staging"), null);
    expect(result.state).toBe("unconfigured");
    expect(JSON.stringify(result)).not.toContain("registry.example");
  });
});

describe("gateway promotion", () => {
  it("fails closed without scoped evidence, and allows only a fully bound gate receipt", async () => {
    const source = await collect(fakeReaders("test"), scope(), config);
    const target = await collect(
      fakeReaders("staging", { gatewayDigest: oldImage }),
      scope("staging"),
      config,
    );
    const before = await promote(
      fakeReaders("staging"),
      scope("staging"),
      source,
      target,
      config,
      image,
    );
    expect(before.exitCode).toBe(2);
    expect(before.canPromote).toBe(false);
    const receipt = {
      ...scope("staging"),
      observedAt: at,
      from: "test",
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
    const check = async (promotion: unknown) =>
      promote(
        fakeReaders("staging", { promotion }),
        scope("staging"),
        source,
        target,
        config,
        image,
      );
    const result = await check(receipt);
    expect(result.canPromote).toBe(true);
    expect(result.exitCode).toBe(0);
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
});
