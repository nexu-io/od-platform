import motionRegistry from "../../compose/registry.motion.json" with { type: "json" };
import { targets, type testServices } from "../../apps/gateway/src/rehearsal.ts";
import { studioTestGateway, studioMotion } from "../../registry/studio.ts";
import { TEST_MOTION_PARTITION } from "../../registry/motion-delivery.ts";
import { mountedReader } from "../../apps/gateway/src/game-mount.ts";
import { afterEach, beforeEach, vi } from "vitest";
import { overlay } from "../../registry/game-test-overlay.ts";
import { direct } from "./production-site-fixture.ts";
import { body, documentHost, payload } from "./motion-release-fixture.ts";
import { readShellHeaders } from "../../apps/gateway/src/env.ts";
import { digest } from "../../apps/gateway/src/motion-metadata.ts";
import { initialPointer } from "../../apps/gateway/src/pointers/model.ts";
import { parseRegistry } from "../../apps/gateway/src/registry.ts";
import { type GatewayOptions } from "../../apps/gateway/src/app.ts";

export const host = new URL(overlay.origin).host;
export const registry = parseRegistry(
  JSON.stringify({
    products: [
      { name: "motion", serviceUrl: overlay.motion },
      { name: "game", serviceUrl: overlay.service },
    ],
    services: motionRegistry.services,
    sharedSessionCookies: { motion: "omm_session" },
    appDelivery: ["game"],
    gameTestPartition: overlay.partition,
  }),
);
export function stubOrigins(target: ReturnType<typeof testServices>) {
  vi.stubEnv("OD_GAME_STORAGE_ORIGIN", target.storage);
  vi.stubEnv("OD_PRECONNECT_ORIGINS", target.motionPreview);
}
export function setupTestSite() {
  beforeEach(() => {
    stubOrigins(targets.cover);
    for (const [name, value] of Object.entries({
      OD_DEPLOYMENT_ENV: "test",
      OD_TEST_SITE_HOST: host,
      OD_PROD_FULL_SITE: "1",
      OD_PROD_MOTION_MOUNT: "1",
      OD_PROD_GAME_MOUNT: "1",
      OD_PROD_PROXY_CHAIN: direct,
      OD_APP_ARCHIVE_PREFIX: "app-releases/test/",
      OD_POINTER_DDB_ENABLED: "1",
      OD_POINTER_DDB_TABLE: "refly-test-od-release-pointers",
      OD_POINTER_DDB_REGION: "us-east-1",
      OD_SHELL_CSP_REPORT_ONLY: "1",
    }))
      vi.stubEnv(name, value);
  });
  afterEach(() => vi.unstubAllEnvs());
}

export const studioPreview = "https://pr-659.open-design-landing-staging.pages.dev";
export const config = {
  origin: studioTestGateway,
  publicOrigin: studioPreview,
  proxyChain: direct,
};
const descriptor = { ...body, manifest: { ...body.manifest, name: "game" } };
export const version = digest(JSON.stringify(descriptor));
export function options(shellDir: string, fingerprint: string): GatewayOptions {
  const pointer = {
    ...initialPointer({ app: "game", environment: "test" }),
    generation: 1,
    hostFingerprint: [fingerprint],
    stable: version,
    emergencyFallback: version,
  };
  return {
    registry,
    deployment: "test",
    shellDir,
    shellHeaders: readShellHeaders(),
    appPointers: new Map([["game", async () => pointer]]),
    appArchive: async (_, path) => {
      if (path !== "/app-releases/test/game/" + version + "/release.json")
        return new Response(null, { status: 404 });
      const metadata = JSON.stringify({ ...descriptor, version });
      return new Response(metadata, {
        headers: { "Content-Length": String(Buffer.byteLength(metadata)) },
      });
    },
  };
}

export const rehearsal = parseRegistry(
  JSON.stringify({
    ...registry,
    motionDelivery: "import-map",
    motionTestPartition: TEST_MOTION_PARTITION,
    products: [
      { name: "motion", serviceUrl: overlay.motion, features: { diskless: true } },
      { name: "game", serviceUrl: overlay.service },
    ],
    home: "/motion/explore",
    defaultLocale: "zh-CN",
    links: { mcpSetup: "/motion/mcp-setup" },
  }),
);

export function registryFor(target: ReturnType<typeof testServices>) {
  return parseRegistry(
    JSON.stringify({
      ...rehearsal,
      gameTestPartition: target.partition,
      motionTestPartition: target.motionPartition,
      products: rehearsal.products.map((product) => ({
        ...product,
        serviceUrl: product.name === studioMotion.studio ? target.motion : target.service,
      })),
    }),
  );
}
export async function rehearsalOptions(
  directory: string,
  target: ReturnType<typeof testServices> = targets.cover,
) {
  const image = "sha256:" + "e".repeat(64);
  const fingerprint = await documentHost(directory);
  const objects = new Map<string, string>();
  function release(name: string, source: string) {
    const metadata = { ...body, source: source.repeat(40), manifest: { ...body.manifest, name } };
    const id = digest(JSON.stringify(metadata));
    const prefix = "/app-releases/test/" + name + "/" + id + "/";
    objects.set(prefix + "release.json", JSON.stringify({ ...metadata, version: id }));
    objects.set(prefix + "files/App.js", payload);
    return id;
  }
  function makeProduct(app: string, key: string) {
    const previous = release(app, "a");
    const next = release(app, "b");
    const current = {
      ...initialPointer({ environment: "test", app: key }),
      generation: 1,
      stable: previous,
      emergencyFallback: previous,
      hostFingerprint: [fingerprint],
    };
    const read = mountedReader(app, key, async () => current);
    return { previous, next, current, read };
  }
  const motion = makeProduct("motion", target.motionPartition);
  const game = makeProduct("game", target.partition);
  stubOrigins(target);
  const input: GatewayOptions = {
    ...options(directory, fingerprint),
    releaseId: image,
    registry: registryFor(target),
    motionPointer: motion.read,
    appPointers: new Map([["game", game.read]]),
    appArchive: async (_, path) => {
      const text = objects.get(path);
      return text
        ? new Response(text, { headers: { "Content-Length": String(Buffer.byteLength(text)) } })
        : new Response(null, { status: 404 });
    },
  };
  return { input, image, motion, game };
}

export const bothMounts = { forward: true, motion: true, game: true };
export const documentHeaders = {
  "sec-fetch-dest": "document",
  cookie: "om_session=game; omm_session=motion; unrelated=private",
  "x-account-id": "synthetic-5",
  authorization: "Bearer untrusted",
};
export const verified = {
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { appUserId: "synthetic-5" },
  activeWorkspaceId: "active",
  workspaces: [{ id: "active", externalWorkspaceId: "external" }],
};
