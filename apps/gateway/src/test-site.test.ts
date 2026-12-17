import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { productionGameShell, productionOrigin } from "../../../registry/production-site.ts";
import { direct, productionFixture } from "../../../scripts/lib/production-site-fixture.ts";
import { body, documentHost } from "../../../scripts/lib/motion-release-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { readProductionSite, readShellHeaders } from "./env.ts";
import { digest } from "./motion-metadata.ts";
import { initialPointer } from "./pointers/model.ts";
import { productionRequestListener } from "./production-site.ts";
import { parseRegistry } from "./registry.ts";
import type { GatewayOptions } from "./app.ts";

const host = new URL(overlay.origin).host;
const registry = parseRegistry(
  JSON.stringify({
    products: [
      { name: "motion", serviceUrl: overlay.motion },
      { name: "game", serviceUrl: overlay.service },
    ],
    services: { product: "/motion-api", auth: "/auth" },
    sharedSessionCookies: { motion: "omm_session" },
    appDelivery: ["game"],
    gameTestPartition: overlay.partition,
  }),
);
beforeEach(() => {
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
    OD_GAME_STORAGE_ORIGIN: overlay.storage,
    OD_PRECONNECT_ORIGINS: overlay.motionPreview,
    OD_SHELL_CSP_REPORT_ONLY: "1",
  }))
    vi.stubEnv(name, value);
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["OD_TEST_SITE_HOST", undefined],
  ["OD_TEST_SITE_HOST", ""],
  ["OD_TEST_SITE_HOST", new URL(productionOrigin).host],
  ["OD_TEST_SITE_HOST", host + ".invalid"],
  ["OD_DEPLOYMENT_ENV", "prod"],
  ["OD_DEPLOYMENT_ENV", "staging"],
  ["OD_DEPLOYMENT_ENV", undefined],
  ["OD_PROD_FULL_SITE", undefined],
  ["OD_PROD_GAME_MOUNT", "yes"],
  ["OD_PROD_PROXY_CHAIN", ""],
  ["OD_PROD_PROXY_CHAIN", "0.0.0.0/0"],
  ["OD_PROD_PROXY_CHAIN", Array(9).fill(direct).join(";")],
  ["OD_PROD_APP_DELIVERY", "1"],
  ["OD_GAME_TEST_OVERLAY", "1"],
  ["OD_OGSD_GAME_MOUNT", "1"],
  ["OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS", direct],
  ["OD_GAME_FULL_SITE_URL", overlay.service],
  ["OD_EXIT_ORIGIN", overlay.origin],
  ["OD_GAME_SIGNING_KID", "key"],
  ["OD_PR_PREVIEW_CONFIG", "preview"],
  ["OD_APP_ARCHIVE_PREFIX", "app-releases/prod/"],
  ["OD_POINTER_DDB_ENABLED", "0"],
  ["OD_POINTER_DDB_TABLE", "other"],
  ["OD_POINTER_DDB_REGION", "other"],
  ["OD_MOTION_STORE", "/disk"],
  ["OD_APP_STORE", "/disk"],
] as const)("rejects %s=%s", (name, value) => {
  vi.stubEnv(name, value);
  expect(readProductionSite).toThrow(/site|production|proxy|Motion|overlay|signing/i);
});

const descriptor = { ...body, manifest: { ...body.manifest, name: "game" } };
const version = digest(JSON.stringify(descriptor));
function options(shellDir: string, fingerprint: string): GatewayOptions {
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

it("requires the shared Test registry, readers and isolated services", () => {
  const headers = readShellHeaders();
  const changes: Partial<GatewayOptions>[] = [
    { deployment: "prod" },
    { productionKeys: async () => "" },
    { appStore: "disk" },
    { motionStore: "disk" },
    { shellDir: "" },
    { appPointers: new Map() },
    { registry: { ...registry, gameTestPartition: "game-mount-other" } },
    { registry: { ...registry, products: [] } },
    { shellHeaders: { ...headers, gameStorageOrigin: productionOrigin } },
    { shellHeaders: { ...headers, gameModelOrigin: productionOrigin } },
    { shellHeaders: { ...headers, preconnectOrigins: [productionOrigin] } },
  ];
  const site = readProductionSite()!;
  const base = options("shell", "fingerprint");
  for (const change of changes)
    expect(() => productionRequestListener({ ...base, ...change }, site)).toThrow(
      "Invalid Test site",
    );
  delete base.appArchive;
  expect(() => productionRequestListener(base, site)).toThrow("Invalid Test site");
});

const flags = [false, true];
it.each(
  flags.flatMap((forward) =>
    flags.flatMap((motion) => flags.map((game) => ({ forward, motion, game }))),
  ),
)("serves shared Test through independent site controls %j", async (settings) => {
  using dir = tempDirectory("test-site-");
  const input = options(dir.path, await documentHost(dir.path));
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    expect(request.headers.get("host")).toBe(host);
    return Response.json({ previewOrigin: overlay.preview });
  });
  using fixture = await productionFixture(settings, { ...input, fetch: send }, (req, res) =>
    res.end(req.headers.host),
  );
  const { read } = fixture;
  const legacy = settings.forward ? host : "";
  const upgrade = { connection: "Upgrade", upgrade: "websocket" };
  for (const path of ["/", "/motion", "/studios/game", "/api/game/games"]) {
    for (const headers of [{}, upgrade])
      expect((await read(path, { ...headers, host: new URL(productionOrigin).host })).status).toBe(
        400,
      );
  }
  expect((await read("/readyz", { host: "internal", "x-forwarded-for": "" })).status).toBe(200);
  const root = await read("/");
  expect(root.status).toBe(settings.forward ? 200 : 404);
  expect(root.body).toBe(legacy);
  expect((await read("/", { "x-forwarded-for": "" })).status).toBe(settings.forward ? 400 : 404);
  const motion = await read("/motion/_shell/__od/registry");
  const motionRegistry = expect.objectContaining({
    exitOrigin: overlay.origin,
    products: [{ name: "motion" }],
  });
  expect(settings.motion ? JSON.parse(motion.body) : motion.body).toEqual(
    settings.motion ? motionRegistry : legacy,
  );
  const callback = await read("/motion/_svc/auth/callback");
  expect(callback.status).toBe(settings.motion || settings.forward ? 200 : 404);
  expect(send.mock.lastCall?.[0].url).toBe(
    settings.motion ? overlay.motion + "/auth/callback" : undefined,
  );
  const page = await read("/studios/game/editor/project");
  expect(page.status).toBe(settings.game || settings.forward ? 200 : 404);
  expect(page.body.includes(version)).toBe(settings.game);
  expect(page.body.includes(overlay.preview)).toBe(settings.game);
  expect(page.body).not.toContain("preview.open-design.ai");
  const published = await read(productionGameShell + "/__od/registry");
  const gameRegistry = expect.objectContaining({
    shellAssetPrefix: productionGameShell,
    pairedGame: settings.motion,
    testOverlay: true,
  });
  expect(settings.game ? JSON.parse(published.body) : published.body).toEqual(
    settings.game ? gameRegistry : legacy,
  );
  const api = "/api/game/games/runtime-config";
  expect((await read(api, { origin: productionOrigin })).status).toBe(
    settings.game ? 403 : root.status,
  );
  expect((await read(api, { origin: overlay.origin })).status).toBe(
    settings.game ? 200 : root.status,
  );
  expect(send.mock.calls.map(([request]) => request.url)).toEqual([
    ...(settings.motion ? [overlay.motion + "/auth/callback"] : []),
    ...(settings.game ? [overlay.service + "/cloud-api/games/runtime-config"] : []),
  ]);
  expect((await read("/api/game/account/billing")).status).toBe(
    settings.game ? (settings.motion ? 404 : 401) : root.status,
  );
});
