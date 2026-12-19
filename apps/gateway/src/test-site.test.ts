import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { accountRollout } from "./account-rollout.ts";
import { targets, type testServices } from "./rehearsal.ts";
import { productionRegistry } from "./production-release.ts";
import {
  studioOrigin,
  studioTestGateway,
  studioLegacyTestOrigin,
  studioGame,
  studioMotion,
} from "../../../registry/studio.ts";
import { BlockList } from "node:net";
import { motionMount } from "../../../registry/shell-mount.ts";
import { ogsdOrigin } from "../../../registry/ogsd-game.ts";
import { TEST_MOTION_PARTITION, motionReleaseBase } from "../../../registry/motion-delivery.ts";
import { mountedReader, motionTestKey, gamePointerApp } from "./game-mount.ts";
import { laneGame, matchesRehearsalRegistry } from "./ogsd.ts";
import { createSecretKey } from "node:crypto";
import { Hono } from "hono";
import { siteMount } from "./production-route.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { productionGameShell, productionOrigin } from "../../../registry/production-site.ts";
import {
  direct,
  productionFixture,
  siteUpstream,
} from "../../../scripts/lib/production-site-fixture.ts";
import { body, documentHost, payload } from "../../../scripts/lib/motion-release-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { readProductionSite, readShellHeaders } from "./env.ts";
import { digest } from "./motion-metadata.ts";
import * as pointers from "./pointers/refresh.ts";
import { initialPointer } from "./pointers/model.ts";
import { productionRequestListener } from "./production-site.ts";
import { parseRegistry } from "./registry.ts";
import { createGateway, type GatewayOptions } from "./app.ts";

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
function stubOrigins(target: ReturnType<typeof testServices>) {
  vi.stubEnv("OD_GAME_STORAGE_ORIGIN", target.storage);
  vi.stubEnv("OD_PRECONNECT_ORIGINS", target.motionPreview);
}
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

const studioPreview = "https://pr-659.open-design-landing-staging.pages.dev";
const config = { origin: studioTestGateway, publicOrigin: studioPreview, proxyChain: direct };
it.each([
  { publicOrigin: undefined },
  { publicOrigin: studioOrigin },
  { publicOrigin: studioPreview + ".invalid" },
  { publicOrigin: studioPreview.replace("659", "660") },
  { publicOrigin: "https://other.powerformer.net" },
  { publicOrigin: "https://unlisted.invalid" },
  { publicOrigin: overlay.origin },
  { publicOrigin: studioTestGateway },
  { origin: productionOrigin },
  { origin: "https://other.powerformer.net" },
  { callbacks: { game: studioOrigin + studioGame.services.auth + "/callback" } },
])("rejects unlisted Test Studio settings %j", (override) => {
  vi.stubEnv("OD_TEST_SITE_HOST", new URL(studioTestGateway).host);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...config, ...override }));
  expect(readProductionSite).toThrow(/OD_STUDIO_SITE/);
});

it.each([undefined, "0"])("keeps the extra Test host disabled with %s", (value) => {
  vi.stubEnv("OD_STUDIO_SITE", value);
  vi.stubEnv("OD_TEST_SITE_HOST", new URL(studioTestGateway).host);
  expect(readProductionSite).toThrow("Invalid Test site");
});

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
  ["OD_GAME_FULL_SITE_ALB_CIDRS", direct],
  ["OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS", direct],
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

const signing = { path: "/unused", kid: "key", start: "2026-12-01", end: "2027-01-01" };
it("rejects a complete Game signing configuration", () => {
  vi.stubEnv("OD_GAME_SIGNING_KEY_PATH", signing.path);
  vi.stubEnv("OD_GAME_SIGNING_KID", signing.kid);
  vi.stubEnv("OD_GAME_SIGNING_START", signing.start);
  vi.stubEnv("OD_GAME_SIGNING_END", signing.end);
  expect(readProductionSite).toThrow("Invalid Test site settings");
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
  const site = readProductionSite()!;
  const changes: Partial<GatewayOptions>[] = [
    { deployment: "prod" },
    { productionKeys: async () => "" },
    { appStore: "disk" },
    { motionStore: "disk" },
    { gameSigning: signing },
    { mount: siteMount(site) },
    { localRouting: { prefixes: [] } },
    { prFrontendPreview: async () => new Response() },
    {
      prPreview: {
        host: "preview.invalid",
        authorization: { key: createSecretKey(Buffer.alloc(32)), verify: async () => false },
        routes: new Hono(),
      },
    },
    { shellDir: "" },
    { appPointers: new Map() },
    { registry: { ...registry, gameTestPartition: "game-mount-other" } },
    { registry: { ...registry, products: [] } },
    { shellHeaders: { ...headers, gameStorageOrigin: productionOrigin } },
    { shellHeaders: { ...headers, gameModelOrigin: productionOrigin } },
    { shellHeaders: { ...headers, preconnectOrigins: [productionOrigin] } },
  ];
  const base = options("shell", "fingerprint");
  for (const change of changes)
    expect(() => productionRequestListener({ ...base, ...change }, site)).toThrow(
      "Invalid Test site",
    );
  delete base.appArchive;
  expect(() => productionRequestListener(base, site)).toThrow("Invalid Test site");
});

const motionPointer = async () => initialPointer({ app: "motion", environment: "test" });
it("rejects unpartitioned Motion delivery and unexpected readers before mounting", () => {
  vi.stubEnv("OD_PROD_MOTION_MOUNT", "0");
  const site = readProductionSite()!;
  const base = options("shell", "fingerprint");
  const delivery = { ...registry, motionDelivery: "import-map" as const };
  for (const change of [
    { registry: delivery },
    { motionPointer },
    { registry: delivery, motionPointer },
  ])
    expect(() => productionRequestListener({ ...base, ...change }, site, false)).toThrow(
      "Invalid Test site",
    );
});

it.each(["OD_PROD_GAME_MOUNT", "OD_PROD_MOTION_MOUNT"])(
  "surfaces construction errors with %s disabled",
  (flag) => {
    vi.stubEnv(flag, "0");
    const site = readProductionSite()!;
    expect(() =>
      productionRequestListener(
        { ...options("shell", "fingerprint"), designMachine: async () => "denied" },
        site,
        false,
      ),
    ).toThrow("Design machine acceptance requires fixed Test Design");
  },
);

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
    if (request.url.endsWith("/auth/me"))
      return Response.json({
        authenticated: true,
        authMode: "oidc",
        authMethod: "session_cookie",
        user: { id: "owner", appUserId: "same" },
        activeWorkspaceId: "local",
        workspaces: [{ id: "local", externalWorkspaceId: "shared" }],
      });
    if (request.url.endsWith("/motion-api/account/summary"))
      return Response.json({ billing: { plan: "team" } });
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
  for (const [response, enabled, preview, storage] of [
    [page, settings.game, overlay.preview, overlay.storage],
    [await read("/motion"), settings.motion, overlay.motionPreview, overlay.motionStorage],
  ] as const) {
    const policy = response.headers["content-security-policy-report-only"] ?? "";
    expect(policy.includes("frame-src " + preview)).toBe(enabled);
    expect(policy.includes("connect-src 'self' " + storage)).toBe(enabled);
  }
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
  const billing = "/motion/_shell/game/api/game/account/billing";
  expect((await read(billing)).status).toBe(
    settings.motion ? (settings.game ? 401 : 404) : root.status,
  );
  const paired = await read(billing, {
    cookie: "om_session=game; omm_session=motion",
    origin: overlay.origin,
    "x-od-game-user": "owner",
    "x-od-game-workspace": "local",
  });
  expect(paired.status).toBe(settings.motion ? (settings.game ? 200 : 404) : root.status);
  expect(paired.body.includes('"plan":"team"')).toBe(settings.motion && settings.game);
});

const rehearsal = parseRegistry(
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

it("requires the exact rehearsal registry and both readers even with mounts off", () => {
  vi.stubEnv("OD_PROD_MOTION_MOUNT", "0");
  vi.stubEnv("OD_PROD_GAME_MOUNT", "0");
  const site = readProductionSite()!;
  const base = { ...options("shell", "fingerprint"), registry: rehearsal };
  const incomplete = { ...rehearsal };
  delete incomplete.motionDelivery;
  for (const input of [
    base,
    { ...base, registry: incomplete, motionPointer },
    { ...base, registry: { ...rehearsal, gameTestPartition: laneGame.partition }, motionPointer },
  ])
    expect(() => productionRequestListener(input, site, false)).toThrow("Invalid Test site");
  expect(() => productionRequestListener({ ...base, motionPointer }, site, false)).not.toThrow();
});

it.each([overlay, laneGame])(
  "excludes Motion archive delivery from the legacy $partition mount",
  (site) => {
    const cover = site === overlay;
    const input = {
      ...options("shell", "fingerprint"),
      registry: {
        ...rehearsal,
        gameTestPartition: site.partition,
        products: [
          { name: "motion", serviceUrl: site.motion },
          { name: "game", serviceUrl: site.service },
        ],
      },
      motionPointer,
      shellHeaders: { ...readShellHeaders(), gameStorageOrigin: site.storage },
      ogsdTrusted: { ingress: undefined, alb: new BlockList(), cloudflare: new BlockList() },
      mount: {
        ...motionMount,
        exitOrigin: cover ? overlay.origin : ogsdOrigin,
        gameService: site.service,
        ogsdGame: true,
        ...(cover && { testOverlay: true }),
      },
    };
    expect(() => createGateway(input)).toThrow(
      cover ? "Invalid shared Test configuration" : "Invalid OGSD Game Test configuration",
    );
  },
);

function registryFor(target: ReturnType<typeof testServices>) {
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
async function rehearsalOptions(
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

const steps = [
  { name: "initial B", forward: false, motion: false, game: false },
  { name: "pass through", forward: true, motion: false, game: false },
  { name: "Motion only", forward: true, motion: true, game: false },
  { name: "both", forward: true, motion: true, game: true },
  { name: "Game only", forward: true, motion: false, game: true },
  { name: "restore B", forward: false, motion: false, game: false },
  { name: "restore both", forward: true, motion: true, game: true },
];

it.each(steps)("isolates the $name configuration from production", ({ forward, motion, game }) => {
  vi.stubEnv("OD_PROD_FULL_SITE", forward ? "1" : "0");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", motion ? "1" : "0");
  vi.stubEnv("OD_PROD_GAME_MOUNT", game ? "1" : "0");
  const site = readProductionSite()!;
  expect(site).toMatchObject({ test: true, forward, motion, game });
  expect(siteMount(site)).toMatchObject({
    exitOrigin: overlay.origin,
    gameService: overlay.service,
  });
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(readProductionSite).toThrow("Invalid Test site settings");
});

it("rehearses all seven steps with direct recovery while the gateway is offline", async () => {
  using dir = tempDirectory("test-site-recovery-");
  const { input, image, motion, game } = await rehearsalOptions(dir.path);
  using original = await siteUpstream((req, res) => {
    const via = req.headers["x-forwarded-host"] ?? "direct";
    res.end([via, req.headers.host, req.url].join(" "));
  });
  const products = [
    { path: "/motion", key: "motion", prefix: "/motion/_shell", version: motion.previous },
    {
      path: "/studios/game/editor/project",
      key: "game",
      prefix: productionGameShell,
      version: game.previous,
    },
  ] as const;
  async function verifyDirect() {
    for (const path of ["/", "/auth/callback?state=a+b", ...products.map((item) => item.path)]) {
      const response = await original.directRead(host, path);
      expect(response.status).toBe(200);
      expect(response.body).toBe("direct " + host + " " + path);
    }
  }
  async function stage(step: (typeof steps)[number]) {
    using gateway = await productionFixture(step, input, original);
    expect((await gateway.read("/readyz")).status).toBe(200);
    const legacy = (path: string) => (step.forward ? [host, host, path].join(" ") : "");
    const root = await gateway.read("/");
    expect(root.status).toBe(step.forward ? 200 : 404);
    expect(root.body).toBe(legacy("/"));
    for (const { path, key, prefix, version: id } of products) {
      const page = await gateway.read(path);
      const modulePath = prefix + motionReleaseBase(id, key) + "App.js";
      const asset = await gateway.read(modulePath);
      expect(page.status).toBe(step[key] ? 200 : root.status);
      expect(page.headers["x-od-release"]).toBe(step[key] ? image : undefined);
      const mounted = expect.stringContaining(id);
      expect(page.body).toEqual(step[key] ? mounted : legacy(path));
      expect(asset.status).toBe(step[key] ? 200 : root.status);
      expect(asset.body).toBe(step[key] ? payload : legacy(modulePath));
    }
    return gateway.read;
  }
  for (const step of steps) {
    if (!step.forward) await verifyDirect();
    const offline = await stage(step);
    await expect(offline("/readyz", { connection: "close" })).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
  }
});

it.each([
  { name: "sm Game only", sm: true, motion: false, studio: JSON.stringify(config) },
  { name: "sm with Motion", sm: true, motion: true, studio: JSON.stringify(config) },
  {
    name: "Cover with the sm public origin",
    sm: false,
    motion: true,
    studio: JSON.stringify({ ...config, publicOrigin: studioLegacyTestOrigin }),
  },
  { name: "Cover with Studio unset", sm: false, motion: false, studio: undefined },
  { name: "Cover with Studio off", sm: false, motion: true, studio: "0" },
])(
  "publishes the legacy Game binding only on the enabled sm listener ($name)",
  async ({ sm, motion, studio }) => {
    vi.stubEnv("OD_TEST_SITE_HOST", new URL(sm ? studioTestGateway : overlay.origin).host);
    vi.stubEnv("OD_STUDIO_SITE", studio);
    using dir = tempDirectory("legacy-game-registry-");
    const { input } = await rehearsalOptions(dir.path, sm ? targets.sm : targets.cover);
    using fixture = await productionFixture({ forward: true, motion, game: true }, input);
    const path = productionGameShell + "/__od/registry";
    const response = await fixture.read(path);
    expect(response.status).toBe(200);
    const published = JSON.parse(response.body);
    const page = await fixture.read("/studios/game/editor/project");
    expect(page.status).toBe(200);
    const inline = /id="od-public-registry">([^<]+)</u.exec(page.body);
    expect(JSON.parse(inline![1]!)).toEqual(published);
    expect(published).toMatchObject({
      products: [{ name: "game" }],
      testOverlay: true,
      ogsdGame: true,
      pairedGame: motion,
      shellAssetPrefix: productionGameShell,
      services: { product: "/api/game", auth: "/auth" },
    });
    expect(published).not.toHaveProperty("studio");
    expect(Object.hasOwn(published, "studioLegacyTest")).toBe(sm);
    expect(published.studioLegacyTest).toBe(sm ? true : undefined);
    expect(published.exitOrigin).toBe(sm ? studioLegacyTestOrigin : undefined);
    const otherHost = sm ? host : new URL(studioLegacyTestOrigin).host;
    expect((await fixture.read(path, { host: otherHost })).status).toBe(400);
    const motionResponse = await fixture.read("/motion/_shell/__od/registry");
    expect(motionResponse.body).not.toContain('"studioLegacyTest"');
  },
);

it("serves only exact gateway probes on the sm Host without forwarded headers", async () => {
  const gateway = new URL(studioTestGateway).host;
  vi.stubEnv("OD_TEST_SITE_HOST", gateway);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify(config));
  using dir = tempDirectory("sm-probes-");
  const { input } = await rehearsalOptions(dir.path, targets.sm);
  const send = vi.fn<() => Promise<Response>>(async () => new Response("unexpected"));
  using fixture = await productionFixture(
    { motion: true, game: true, forward: true },
    { ...input, fetch: send },
  );
  async function probe(path: string) {
    const req = fixture.start(path, { host: gateway });
    req.removeHeader("x-forwarded-for");
    const received = once(req, "response");
    req.end();
    const [res] = (await received) as [IncomingMessage];
    res.resume();
    return res.statusCode;
  }
  expect(await probe("/healthz")).toBe(200);
  expect(await probe("/readyz")).toBe(200);
  for (const path of ["/healthz/", "/READYZ", "/studio/", "/studio/../readyz", "/%68ealthz"])
    expect(await probe(path)).toBe(403);
  fixture.drain();
  expect(await probe("/readyz")).toBe(503);
  expect(await probe("/healthz")).toBe(200);
  expect(send).not.toHaveBeenCalled();
});

it("accepts the shared cross-zone Worker address only on the verified sm Studio chain", async () => {
  const gateway = new URL(studioTestGateway).host;
  const proxyChain = direct + ";10.10.0.0/24;172.64.0.0/13,2a06:98c0::/29";
  vi.stubEnv("OD_TEST_SITE_HOST", gateway);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...config, proxyChain }));
  using dir = tempDirectory("studio-worker-");
  const { input, motion, game } = await rehearsalOptions(dir.path, targets.sm);
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => new Response("site"));
  using fixture = await productionFixture(
    { motion: true, game: true, forward: true },
    { ...input, fetch: send },
    undefined,
    proxyChain,
  );
  const worker = "2a06:98c0:3600::103";
  const hops = ", 172.64.32.10, 10.10.0.2";
  const read = (path: string, extra = {}) =>
    fixture.read(path, {
      host: gateway,
      "x-forwarded-host": new URL(studioPreview).host,
      "x-forwarded-proto": "https",
      "x-original-uri": path,
      "x-od-studio-hop": "1",
      "cf-connecting-ip": worker,
      "x-forwarded-for": worker + hops,
      ...extra,
    });
  expect((await read("/studio")).status).toBe(200);
  expect(send.mock.lastCall![0].headers.get("x-forwarded-for")).toBe(worker);
  expect((await read("/studio/motion")).body).toContain(motion.previous);
  expect((await read("/studio/game?tag=a%20b&tag=%2B")).body).toContain(game.previous);
  for (const extra of [
    { "cf-connecting-ip": "192.0.2.18" },
    { "x-forwarded-for": "192.0.2.18" + hops },
    { "x-forwarded-for": "192.0.2.18, " + worker + hops },
    { "x-forwarded-for": worker + ", 192.0.2.18, 10.10.0.2" },
    { "x-forwarded-for": worker + ", 172.64.32.10, 192.0.2.18" },
    { "x-forwarded-for": "172.64.32.11" + hops, "cf-connecting-ip": "172.64.32.11" },
    { "x-od-studio-hop": "0" },
    { "x-forwarded-host": gateway },
    { "x-original-uri": "/studio/" },
  ])
    expect((await read("/studio", extra)).status).toBe(403);
  expect((await fixture.read("/studio", { host: gateway })).status).toBe(403);
  expect((await read("/motion", { host: new URL(studioLegacyTestOrigin).host })).status).toBe(400);
});

const smGamePreview = "https://preview-opengame-sm.open-design.powerformer.net";

it("serves the sm Game preview origin declared by its runtime and rejects Cover responses", async () => {
  const gateway = new URL(studioTestGateway).host;
  vi.stubEnv("OD_TEST_SITE_HOST", gateway);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify(config));
  using dir = tempDirectory("sm-game-preview-");
  const { input } = await rehearsalOptions(dir.path, targets.sm);
  const send = vi.fn<(request: Request) => Promise<Response>>();
  using fixture = await productionFixture(bothMounts, { ...input, fetch: send });
  const read = (path: string) => fixture.read(path, smHeaders(path));
  const runtime = studioGame.serviceBase + "/games/runtime-config";
  const data = { previewOrigin: smGamePreview, publishMarket: "global" };
  send.mockResolvedValueOnce(Response.json(data));
  const configResponse = await read(runtime);
  expect(configResponse.status).toBe(200);
  expect(JSON.parse(configResponse.body)).toEqual(data);
  expect(send.mock.lastCall![0].url).toBe(targets.sm.service + "/cloud-api/games/runtime-config");
  const page = await fixture.read(studioGame.home, {
    ...smHeaders(studioGame.home),
    accept: "text/html",
  });
  expect(page.body).toContain('name="openmotion-preview-origin" content="' + smGamePreview + '"');
  expect(page.headers["content-security-policy-report-only"]).toContain(
    "frame-src " + smGamePreview,
  );
  expect(page.body).not.toContain(overlay.preview);
  send.mockResolvedValueOnce(Response.json({ previewOrigin: overlay.preview }));
  expect((await read(runtime)).status).toBe(502);
});

function smHeaders(path: string) {
  return {
    host: new URL(studioTestGateway).host,
    "x-forwarded-host": new URL(studioPreview).host,
    "x-forwarded-proto": "https",
    "x-original-uri": path,
    "sec-fetch-site": "same-origin",
    origin: studioPreview,
    accept: "application/json",
  };
}

const coverBase = "/studio/_api/site/motion-api/games/";
it("routes sm Explore covers through the Game image relay", async () => {
  using dir = tempDirectory("sm-covers-");
  using site = await smStudioAuth(dir.path);
  const suffix = "gold-miner/play/cover.webp?v=1";
  const path = coverBase + suffix;
  for (const method of ["GET", "HEAD"]) {
    site.send.mockResolvedValueOnce(
      new Response("image", { headers: { "content-type": "image/webp" } }),
    );
    const reply = await site.read(path, smHeaders(path), method);
    expect(reply.status).toBe(200);
    expect(reply.body).toBe(method === "GET" ? "image" : "");
    expect(reply.headers["content-type"]).toBe("image/webp");
    expect(reply.headers["cache-control"]).toBe("private, no-store");
    const sent = site.send.mock.lastCall![0];
    expect(sent.url).toBe(targets.sm.service + "/cloud-api/games/" + suffix);
    expect(sent.method).toBe(method);
    expect(sent.headers.get("host")).toBe(new URL(studioPreview).host);
  }
  site.send.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await site.read(path, site.headers(path))).status).toBe(401);
  expect(site.send.mock.lastCall![0].url).toBe(targets.sm.service + "/auth/me");
});

it("rejects sm cover lookalikes and writes before contacting Game", async () => {
  using dir = tempDirectory("sm-cover-deny-");
  using site = await smStudioAuth(dir.path);
  const path = coverBase + "demo/play/cover.webp";
  const directPath = studioGame.serviceBase + "/games/demo/play/cover.webp";
  expect((await site.read(directPath, smHeaders(directPath), "HEAD")).status).toBe(404);
  const cross = { ...smHeaders(path), "sec-fetch-site": "cross-site" };
  expect((await site.read(path, cross)).status).toBe(403);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    expect((await site.read(path, smHeaders(path), method)).status).toBe(404);
  for (const suffix of [
    "../demo/play/cover.webp",
    "demo/play/../cover.webp",
    "g%2Fdemo/play/cover.webp",
    "demo/play/%252e%252e/cover.webp",
    "demo/play/%63over.webp",
    "demo/play/cover%2Ewebp",
    "demo/play/cover.svg",
    "demo/play/cover.html",
    "demo/play/cover.js.webp",
    "demo/play/other.png",
    "demo/play/sub/cover.webp",
    "demo/preview-url",
  ]) {
    const target = coverBase + suffix;
    expect((await site.read(target, smHeaders(target))).status).toBe(404);
  }
  expect(site.send).not.toHaveBeenCalled();
});

it("forwards only the sm Studio agent reads and same-origin tracking POST to OpenGame", async () => {
  vi.stubEnv("OD_TEST_SITE_HOST", new URL(studioTestGateway).host);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify(config));
  using dir = tempDirectory("sm-agent-");
  const { input } = await rehearsalOptions(dir.path, targets.sm);
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request) =>
    Response.json(
      { ok: true },
      {
        status: request.method === "POST" ? 202 : 200,
        headers: { "set-cookie": "om_session=unexpected" },
      },
    ),
  );
  using fixture = await productionFixture(bothMounts, { ...input, fetch: send });
  const base = "/studio/_api/site";
  const tracking = base + "/motion-api/tracking";
  for (const local of [
    "/cloud-api/agent-runtimes",
    "/motion-api/github-stars",
    "/motion-api/design/catalog/templates?scenario=slides&limit=1",
    "/motion-api/tracking",
  ]) {
    const path = base + local;
    const result = await fixture.read(path, smHeaders(path));
    expect(result.status).toBe(200);
    expect(result.headers["set-cookie"]).toBeUndefined();
    const sent = send.mock.lastCall![0];
    expect(sent.url).toBe(targets.sm.service + local);
    expect(sent.method).toBe("GET");
    expect(sent.headers.get("x-od-public-origin")).toBe(studioPreview);
  }
  const beacon = JSON.stringify({ events: [] });
  const headers = {
    ...smHeaders(tracking),
    "content-type": "application/json",
    cookie: documentHeaders.cookie,
    authorization: documentHeaders.authorization,
  };
  const req = fixture.start(tracking, headers, "POST");
  const received = once(req, "response");
  req.end(beacon);
  const [result] = (await received) as [IncomingMessage];
  result.resume();
  expect(result.statusCode).toBe(202);
  expect(result.headers["set-cookie"]).toBeUndefined();
  const posted = send.mock.lastCall![0];
  expect(posted.url).toBe(targets.sm.service + "/motion-api/tracking");
  expect(posted.headers.get("cookie")).toBe("om_session=game");
  expect(posted.headers.has("authorization")).toBe(false);
  expect(posted.headers.get("origin")).toBe(studioPreview);
  expect(posted.headers.get("sec-fetch-site")).toBe("same-origin");
  expect(await posted.text()).toBe(beacon);
  send.mockClear();
  for (const [local, method] of [
    ["/cloud-api/agent-runtimes", "POST"],
    ["/motion-api/github-stars", "POST"],
    ["/motion-api/design/catalog/templates", "POST"],
    ["/motion-api/design/catalog/templates/example", "GET"],
    ["/motion-api/tracking/webmcp", "POST"],
    ["/motion-api/tracking", "PUT"],
    ["/motion-api/tracking/", "GET"],
  ] as const) {
    const path = base + local;
    expect((await fixture.read(path, smHeaders(path), method)).status).toBe(404);
  }
  for (const extra of [{ origin: studioOrigin }, { "sec-fetch-site": "cross-site" }]) {
    expect((await fixture.read(tracking, { ...headers, ...extra }, "POST")).status).toBe(403);
  }
  expect(send).not.toHaveBeenCalled();
});

it.each([
  [studioPreview, studioTestGateway, targets.sm],
  [studioLegacyTestOrigin, overlay.origin, targets.cover],
] as const)(
  "isolates the Studio public origin %s from the old Test listener %s",
  async (publicOrigin, listener, target) => {
    const callbacks = {
      game: publicOrigin + studioGame.services.auth + "/callback/id",
      motion: publicOrigin + studioMotion.services.auth + "/callback/id",
    };
    vi.stubEnv("OD_TEST_SITE_HOST", new URL(listener).host);
    vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...config, publicOrigin, callbacks }));
    using dir = tempDirectory("studio-test-");
    const { input, motion, game } = await rehearsalOptions(dir.path, target);
    const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) => {
      if (new URL(request.url).pathname === "/auth/login")
        return new Response(null, {
          status: 302,
          headers: [
            ["location", publicOrigin + "/editor/demo"],
            ["set-cookie", "om_session=a; Domain=.powerformer.net; Path=/"],
            ["set-cookie", "omm_session=b; Domain=.open-design.ai; Path=/"],
          ],
        });
      if (new URL(request.url).pathname === "/")
        return new Response("test", {
          headers: {
            "content-security-policy":
              "default-src 'self'; connect-src " +
              studioTestGateway +
              " " +
              studioOrigin +
              ".invalid",
            "content-security-policy-report-only": "form-action " + studioOrigin,
          },
        });
      return Response.json({ previewOrigin: target.preview });
    });
    using fixture = await productionFixture(
      { motion: true, game: true, forward: true },
      { ...input, fetch: send },
      (req, res) => res.end(req.headers.host),
    );
    const publicHost = new URL(publicOrigin).host;
    const read = (path: string, extra = {}, method = "GET") =>
      fixture.read(
        path,
        {
          host: new URL(studioTestGateway).host,
          "x-forwarded-host": publicHost,
          "x-forwarded-proto": "https",
          "x-original-uri": path,
          "x-od-public-origin": studioOrigin,
          cookie: "om_session=a; omm_session=b",
          ...extra,
        },
        method,
      );
    expect((await fixture.read("/")).body).toBe(new URL(target.origin).host);
    expect((await fixture.read("/motion")).body).toContain(motion.previous);
    expect((await fixture.read("/studios/game")).body).toContain(game.previous);
    expect((await read("/studio/", { origin: studioOrigin })).status).toBe(403);
    expect(
      (await read("/studio/", { "x-forwarded-host": new URL(studioOrigin).host })).status,
    ).toBe(403);
    const guest = { origin: publicOrigin, cookie: "" };
    expect((await read(pricing, guest)).status).toBe(target === targets.sm ? 401 : 404);
    expect((await read(challenge, guest, "POST")).status).toBe(target === targets.sm ? 200 : 404);
    const home = await read("/studio/");
    expect(home.headers["content-security-policy"]).toBe(
      "default-src 'self'; connect-src " + publicOrigin + " " + studioOrigin + ".invalid",
    );
    expect(home.headers["content-security-policy-report-only"]).toBe("form-action " + publicOrigin);
    expect(send.mock.lastCall![0].url).toBe(target.service + "/");
    for (const [app, release, service, storage, frame] of [
      [studioGame, game.previous, target.service, target.storage, target.preview],
      [studioMotion, motion.previous, target.motion, target.motionStorage, target.motionPreview],
    ] as const) {
      const page = await read(app.home);
      expect(page.status).toBe(200);
      expect(page.body).toContain(release);
      const csp = page.headers["content-security-policy-report-only"];
      expect(csp).toContain("frame-src " + frame);
      expect(csp).toContain("connect-src 'self' " + storage);
      const published = await read(app.serviceBase + "/__od/registry");
      expect(page.body).not.toContain('"studioLegacyTest"');
      expect(JSON.parse(published.body)).not.toHaveProperty("studioLegacyTest");
      expect(JSON.parse(published.body)).toMatchObject({
        testOverlay: true,
        exitOrigin: publicOrigin,
        studio: app.studio,
      });
      const login = await read(app.services.auth + "/login");
      const isGame = app === studioGame;
      expect(login.headers.location).toBe(
        isGame ? "/studio/editor/demo" : "/studio/motion/editor/demo",
      );
      const name = isGame ? "om_session=a" : "omm_session=b";
      expect(login.headers["set-cookie"]).toEqual([
        name + "; Secure; HttpOnly; SameSite=Lax; Path=" + (isGame ? "/studio" : app.serviceBase),
      ]);
      const upstream = send.mock.lastCall![0];
      expect(upstream.url).toContain(service + "/auth/login");
      expect(upstream.headers.get("host")).toBe(publicHost);
      expect(upstream.headers.get("x-od-public-origin")).toBe(isGame ? publicOrigin : null);
      expect(upstream.headers.get("cookie")).toBe(name);
      expect(upstream.headers.get("x-od-oidc-callback")).toBe(callbacks[app.studio]);
      const callback = await read(app.services.auth + "/callback/id?state=test", {
        "sec-fetch-site": "cross-site",
      });
      expect(callback.status).toBe(200);
      expect(send.mock.lastCall![0].url).toBe(service + "/auth/callback?state=test");
    }
    const authorize = "https://vela-api.powerformer.net/api/auth/oauth2/authorize?state=test";
    const file = "/api/projects/demo/thumbnail";
    const object = target.motionStorage + "/object?signature=test";
    const redirect = async (path: string, location: string) => {
      send.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
      return read(path);
    };
    using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const app of [studioGame, studioMotion]) {
      const path = app.services.auth + "/login";
      expect((await redirect(path, authorize)).headers.location).toBe(authorize);
      for (const to of [
        "https://amr-api.open-design.ai/oauth/authorize",
        "https://unlisted.invalid/",
        object,
      ]) {
        const blocked = await redirect(path, to);
        expect(blocked.status).toBe(502);
        expect(blocked.headers.location).toBeUndefined();
      }
    }
    expect((await redirect("/studio/", authorize)).status).toBe(502);
    expect((await redirect("/studio/", publicOrigin + "/editor/demo")).headers.location).toBe(
      "/studio/editor/demo",
    );
    expect((await redirect("/studio/", studioOrigin + "/editor/demo")).status).toBe(502);
    expect(warn).toHaveBeenCalledTimes(8);
    const media = (path: string, location: string) => {
      send.mockResolvedValueOnce(Response.json(verified));
      return redirect(studioMotion.serviceBase + path, location);
    };
    expect((await media(file, object)).headers.location).toBe(object);
    const preview = "/api/projects/demo/preview";
    const composition = preview + "/comp/scene.html";
    const clip = preview + "/assets/clip.mp4";
    const previewOrigin = target.motionPreview;
    const otherPreview =
      target === targets.sm ? targets.cover.motionPreview : targets.sm.motionPreview;
    expect((await media(preview, otherPreview + preview)).status).toBe(502);
    for (const path of [preview, preview + "/", composition]) {
      const destination = previewOrigin + path + "?pt=private";
      expect((await media(path, destination)).headers.location).toBe(destination);
      const rejected = await media(path, object);
      expect(rejected.status).toBe(502);
      expect(rejected.headers.location).toBeUndefined();
    }
    expect((await media(clip, object)).headers.location).toBe(object);
    expect((await media(clip, previewOrigin + clip)).status).toBe(502);
    expect((await media(composition, previewOrigin + preview)).status).toBe(502);
    expect((await media(composition, "https://preview.open-design.ai" + composition)).status).toBe(
      502,
    );
    for (const other of [
      target.storage + "/object",
      object.replace("-test-", "-prod-"),
      object.replace(".us-east-1", ""),
    ]) {
      const rejected = await media(file, other);
      expect(rejected.status).toBe(502);
      expect(rejected.headers.location).toBeUndefined();
    }
    for (const path of [
      studioGame.serviceBase + "/games/runtime-config",
      "/studio/_api/site/cloud-api/games/runtime-config",
    ]) {
      expect((await read(path, { origin: publicOrigin, cookie: "" })).status).toBe(200);
      expect(send.mock.lastCall![0].url).toBe(target.service + "/cloud-api/games/runtime-config");
      expect(send.mock.lastCall![0].headers.get("x-od-public-origin")).toBe(publicOrigin);
    }
  },
);

it("switches each Test package back and forth on the same gateway and retains old assets", async () => {
  using dir = tempDirectory("test-archive-switch-");
  const { input, image, motion, game } = await rehearsalOptions(dir.path);
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    expect(() => createGateway(input)).toThrow("OGSD Game mount disabled");
    using gateway = await productionFixture({ forward: true, motion: true, game: true }, input);
    async function verify() {
      for (const [path, product] of [
        ["/motion", motion],
        ["/studios/game/editor/project", game],
      ] as const) {
        const response = await gateway.read(path);
        expect(response.status).toBe(200);
        expect(response.headers["x-od-release"]).toBe(image);
        const html = response.body;
        expect(html).toContain(product.current.stable);
        expect(html).toContain('"generation":' + product.current.generation);
      }
    }
    await verify();
    for (const item of [motion, game]) {
      for (const target of [item.next, item.previous]) {
        item.current.stable = target;
        item.current.generation++;
        await vi.advanceTimersByTimeAsync(2100);
        await verify();
      }
    }
    for (const target of [motion.previous, motion.next]) {
      const base = "/motion/_shell" + motionReleaseBase(target);
      expect((await gateway.read(base + "App.js")).body).toBe(payload);
      expect((await gateway.read(base + "release.json")).status).toBe(404);
    }
    motion.current.stable = "b4";
    motion.current.generation++;
    await vi.advanceTimersByTimeAsync(2100);
    expect((await gateway.read("/motion")).status).toBe(503);
    const healthy = await gateway.read("/studios/game/editor/project");
    expect(healthy.status).toBe(200);
    expect(healthy.body).toContain(game.previous);
    expect(healthy.headers["x-od-release"]).toBe(image);
  } finally {
    vi.useRealTimers();
  }
});

const bothMounts = { forward: true, motion: true, game: true };
const documentHeaders = {
  "sec-fetch-dest": "document",
  cookie: "om_session=game; omm_session=motion; unrelated=private",
  "x-account-id": "synthetic-5",
  authorization: "Bearer untrusted",
};
const verified = {
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { appUserId: "synthetic-5" },
  activeWorkspaceId: "active",
  workspaces: [{ id: "active", externalWorkspaceId: "external" }],
};

const upgrade = studioGame.services.auth + "/upgrade-handoff";
const challenge = studioGame.services.auth + "/one-tap/challenge";
const pricing = upgrade + "?targetPath=%2Fpricing&requireAuth=1";
const vela = "https://vela-api.powerformer.net/api/auth/one-tap/handoff?ticket=fixture";

async function smStudioAuth(root: string) {
  const gateway = new URL(studioTestGateway).host;
  vi.stubEnv("OD_TEST_SITE_HOST", gateway);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify(config));
  const { input } = await rehearsalOptions(root, targets.sm);
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => Response.json(verified));
  const fixture = await productionFixture(bothMounts, { ...input, fetch: send });
  const headers = (path: string) => ({
    host: gateway,
    "x-forwarded-host": new URL(studioPreview).host,
    "x-forwarded-proto": "https",
    "x-original-uri": path,
    "sec-fetch-site": "same-origin",
    accept: "application/json",
    origin: studioPreview,
    cookie: documentHeaders.cookie,
    authorization: documentHeaders.authorization,
  });
  return { ...fixture, send, headers };
}

it("keeps the sm Motion shell session probe separate from upstream auth routes", async () => {
  using dir = tempDirectory("sm-motion-session-");
  using site = await smStudioAuth(dir.path);
  const read = (path: string) => site.read(path, site.headers(path));
  const session = await read(studioMotion.serviceBase + "/session");
  expect(session.status).toBe(200);
  expect(JSON.parse(session.body)).toEqual({ state: "matched" });
  site.send
    .mockResolvedValueOnce(Response.json(verified))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect((await read(studioMotion.services.auth + "/session")).status).toBe(404);
  expect(site.send.mock.calls.map(([request]) => request.url)).toEqual([
    targets.sm.motion + "/auth/me",
    targets.sm.motion + "/auth/me",
    targets.sm.motion + "/auth/session",
  ]);
});

it("forwards authenticated sm Game handoffs and challenges with only the Game session", async () => {
  using dir = tempDirectory("sm-game-auth-");
  using site = await smStudioAuth(dir.path);
  const { send, headers } = site;
  const challengeBody = JSON.stringify({ attemptId: "test-attempt" });
  send
    .mockResolvedValueOnce(Response.json(verified))
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: vela } }))
    .mockResolvedValueOnce(
      Response.json(
        { challengeId: "test" },
        {
          headers: { "set-cookie": "om_onetap_ctx_0123456789abcdef=ctx; Path=/auth" },
        },
      ),
    );
  const { origin: _origin, ...navigation } = headers(pricing);
  const handoff = await site.read(pricing, navigation);
  expect(handoff.status).toBe(302);
  expect(handoff.headers.location).toBe(vela);
  expect(handoff.headers["cache-control"]).toContain("no-store");
  expect(handoff.headers["referrer-policy"]).toBe("no-referrer");
  const req = site.start(
    challenge,
    { ...headers(challenge), "content-type": "application/json" },
    "POST",
  );
  const received = once(req, "response");
  req.end(challengeBody);
  const [result] = (await received) as [IncomingMessage];
  result.resume();
  expect(result.statusCode).toBe(200);
  expect(result.headers["set-cookie"]).toEqual([
    "om_onetap_ctx_0123456789abcdef=ctx; Secure; HttpOnly; SameSite=Lax; Path=/studio",
  ]);
  expect(send.mock.calls.map(([r]) => [r.method, r.url])).toEqual([
    ["GET", targets.sm.service + "/auth/me"],
    ["GET", targets.sm.service + "/auth/upgrade-handoff?targetPath=%2Fpricing&requireAuth=1"],
    ["POST", targets.sm.service + "/auth/one-tap/challenge"],
  ]);
  for (const [request] of send.mock.calls) {
    expect(request.headers.get("cookie")).toBe("om_session=game");
    expect(request.headers.get("x-od-public-origin")).toBe(studioPreview);
    expect(request.headers.has("authorization")).toBe(false);
    expect(request.headers.get("accept")).toBe("application/json");
  }
  const sent = send.mock.lastCall![0];
  expect(sent.headers.get("origin")).toBe(studioPreview);
  expect(await sent.text()).toBe(challengeBody);
});

it("forwards a same-origin sm Game challenge before sign-in without a session probe", async () => {
  using dir = tempDirectory("sm-game-challenge-");
  using site = await smStudioAuth(dir.path);
  const read = (extra: Record<string, string>) =>
    site.read(
      challenge,
      { ...site.headers(challenge), cookie: "omm_session=motion", ...extra },
      "POST",
    );
  expect((await read({ origin: "https://unrelated.invalid" })).status).toBe(403);
  expect((await read({ "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(site.send).not.toHaveBeenCalled();
  const data = { challengeId: "before-sign-in" };
  site.send.mockResolvedValueOnce(Response.json(data));
  const response = await read({});
  expect(response.status).toBe(200);
  expect(JSON.parse(response.body)).toEqual(data);
  expect(site.send).toHaveBeenCalledOnce();
  const sent = site.send.mock.lastCall![0];
  expect(sent.url).toBe(targets.sm.service + "/auth/one-tap/challenge");
  expect(sent.headers.has("cookie")).toBe(false);
  expect(sent.headers.has("authorization")).toBe(false);
});

it("requires a same-origin verified Game session for an sm upgrade handoff", async () => {
  using dir = tempDirectory("sm-game-session-");
  using site = await smStudioAuth(dir.path);
  const read = (extra: Record<string, string>) =>
    site.read(pricing, { ...site.headers(pricing), ...extra });
  expect((await read({ origin: "https://unrelated.invalid" })).status).toBe(403);
  expect((await read({ "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await read({ cookie: "omm_session=motion" })).status).toBe(401);
  expect(site.send).not.toHaveBeenCalled();
  site.send.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await read({})).status).toBe(401);
  site.send.mockResolvedValueOnce(Response.json({}));
  expect((await read({})).status).toBe(503);
  expect(site.send.mock.calls.map(([r]) => r.url)).toEqual(
    Array(2).fill(targets.sm.service + "/auth/me"),
  );
});

it("keeps adjacent Game auth routes closed and rejects unrelated sm handoff destinations", async () => {
  using dir = tempDirectory("sm-game-deny-");
  using site = await smStudioAuth(dir.path);
  for (const [path, method] of [
    [upgrade, "POST"],
    [upgrade, "HEAD"],
    [upgrade + "/", "GET"],
    [challenge, "GET"],
    [challenge + "/more", "POST"],
    [studioGame.services.auth + "/one-tap", "POST"],
  ] as const)
    expect((await site.read(path, site.headers(path), method)).status).toBe(404);
  const { origin: _origin, ...withoutOrigin } = site.headers(challenge);
  expect((await site.read(challenge, withoutOrigin, "POST")).status).toBe(403);
  expect(site.send).not.toHaveBeenCalled();
  for (const [location, status] of [
    [vela.replace("vela-api.powerformer.net", "amr-api.open-design.ai"), 302],
    [vela.replace("handoff", "other"), 302],
    [vela + "&ticket=another", 302],
    [vela + "#fragment", 302],
    ["/studio/", 302],
    [vela, 307],
  ] as const) {
    site.send
      .mockResolvedValueOnce(Response.json(verified))
      .mockResolvedValueOnce(new Response("private", { status, headers: { location } }));
    const reply = await site.read(pricing, site.headers(pricing));
    expect(reply.status).toBe(502);
    expect(reply.headers.location).toBeUndefined();
    expect(reply.body).not.toContain("private");
  }
});

async function rolloutFixture(root: string) {
  vi.stubEnv("OD_ACCOUNT_ROLLOUT", "1");
  const fixture = await rehearsalOptions(root);
  for (const product of [fixture.motion, fixture.game]) {
    product.current.candidate = product.next;
    product.current.rolloutId = "test-account-rollout";
    product.current.weight = 25;
    product.current.approval = "fixture";
  }
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => Response.json(verified));
  return { ...fixture, send, gatewayOptions: { ...fixture.input, fetch: send } };
}

it("rejects malformed account routing settings", () => {
  vi.stubEnv("OD_ACCOUNT_ROLLOUT", "yes");
  expect(readProductionSite).toThrow("OD_ACCOUNT_ROLLOUT");
});

it.each([
  { app: "motion", path: "/motion", service: overlay.motion, session: "omm_session=motion" },
  { app: "game", path: "/studios/game", service: overlay.service, session: "om_session=game" },
] as const)(
  "resolves only the mounted $app session across replicas and generations",
  async ({ app, path, service, session }) => {
    using dir = tempDirectory("account-rollout-");
    const fixture = await rolloutFixture(dir.path);
    const { current, previous, next } = fixture[app];
    const { send } = fixture;
    send.mockImplementation(async (request) =>
      Response.json(
        request.headers.get("cookie") === session
          ? verified
          : { ...verified, user: { appUserId: "synthetic-1" } },
      ),
    );
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    try {
      using readers = vi.spyOn(pointers, "refreshingPointer");
      using a = await productionFixture(bothMounts, fixture.gatewayOptions);
      using b = await productionFixture(bothMounts, fixture.gatewayOptions);
      for (const [weight, kill, candidate] of [
        [0, false, false],
        [5, false, false],
        [25, false, true],
        [50, false, true],
        [25, false, true],
        [25, true, false],
        [100, true, false],
        [100, false, true],
        [0, false, false],
      ] as const) {
        Object.assign(current, { weight, kill, generation: current.generation + 1 });
        await vi.advanceTimersByTimeAsync(2100);
        await Promise.all(readers.mock.results.map(({ value }) => value.pendingReplacement()));
        send.mockClear();
        const lookup = weight > 0 && weight < 100 && !kill;
        for (const replica of [a, b]) {
          const result = await replica.read(path, documentHeaders);
          expect(result.status).toBe(200);
          expect(result.headers["x-od-release"]).toBe(fixture.image);
          expect(result.headers["cache-control"]).toContain("no-store");
          expect(result.headers["set-cookie"]).toBeUndefined();
          expect(result.body).toContain('"generation":' + current.generation);
          expect(result.body).toContain('"version":"' + (candidate ? next : previous) + '"');
          expect(result.body).not.toContain("synthetic-");
          const excluded = await replica.read(path, {
            ...documentHeaders,
            cookie: session + "-other",
          });
          const other = weight === 100 && !kill ? next : previous;
          expect(excluded.body).toContain('"version":"' + other + '"');
          expect(excluded.body).toContain('"generation":' + current.generation);
          const anonymous = await replica.read(path, { "sec-fetch-dest": "document" });
          expect(anonymous.body).toContain(weight === 100 && !kill ? next : previous);
        }
        expect(send).toHaveBeenCalledTimes(lookup ? 4 : 0);
        for (const [index, [request]] of send.mock.calls.entries()) {
          expect(request.url).toBe(service + "/auth/me");
          expect(request.method).toBe("GET");
          expect(request.redirect).toBe("manual");
          expect(request.headers.get("host")).toBe(host);
          expect(request.headers.get("cookie")).toBe(index % 2 ? session + "-other" : session);
          expect(request.headers.has("x-account-id")).toBe(false);
          expect(request.headers.has("authorization")).toBe(false);
        }
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

it("rechecks the account on each navigation through switch, logout and invalid identities", async () => {
  using dir = tempDirectory("account-switch-");
  const { gatewayOptions, motion, send } = await rolloutFixture(dir.path);
  using server = await productionFixture(bothMounts, gatewayOptions);
  const page = async () => (await server.read("/motion", documentHeaders)).body;
  expect(await page()).toContain(motion.next);
  for (const change of [
    { user: { appUserId: "synthetic-1" } },
    { authenticated: false },
    { authMode: "local" },
    { authMethod: "token" },
    { user: { id: "synthetic-5" } },
    { user: { appUserId: " synthetic-5" } },
    { user: { appUserId: "" } },
    { workspaces: [] },
  ]) {
    send.mockResolvedValueOnce(Response.json({ ...verified, ...change }));
    expect(await page()).toContain(motion.previous);
  }
  for (const status of [302, 401, 503]) {
    send.mockResolvedValueOnce(new Response(null, { status }));
    expect(await page()).toContain(motion.previous);
  }
  expect(await page()).toContain(motion.next);
  expect(send).toHaveBeenCalledTimes(13);
});

it.each([
  { dnt: "1" },
  { "sec-gpc": "1" },
  { dnt: "0, 1" },
  { "sec-gpc": "1, 0" },
  { cookie: "om_session=game" },
  { cookie: "omm_oidc_intent=only" },
  { cookie: "omm_session=" },
  { cookie: "omm_session=one; omm_session=two" },
  { cookie: "omm_session=one; omm_sso_session_0123456789abcdef=two" },
  { cookie: "omm_session=one; omm_oidc_tx=switching" },
  { "sec-fetch-dest": "empty" },
])("keeps ineligible requests stable before any account lookup %j", async (headers) => {
  using dir = tempDirectory("account-skip-");
  const { gatewayOptions, motion, send } = await rolloutFixture(dir.path);
  using server = await productionFixture(bothMounts, gatewayOptions);
  expect((await server.read("/motion", { ...documentHeaders, ...headers })).body).toContain(
    motion.previous,
  );
  expect(send).not.toHaveBeenCalled();
});

it("bounds a stalled account lookup and ignores its late result", async () => {
  using dir = tempDirectory("account-deadline-");
  const { gatewayOptions, game, send } = await rolloutFixture(dir.path);
  const late = Promise.withResolvers<Response>();
  send.mockReturnValueOnce(late.promise);
  using server = await productionFixture(bothMounts, gatewayOptions);
  const page = await server.read("/studios/game", documentHeaders);
  expect(page.body).toContain(game.previous);
  expect(send.mock.calls[0]?.[0].signal.aborted).toBe(true);
  late.resolve(Response.json(verified));
  expect((await server.read("/studios/game", documentHeaders)).body).toContain(game.next);
});

it("leaves ordinary Test admission intact by default and ignores account routing with rules", async () => {
  using dir = tempDirectory("account-off-");
  const { gatewayOptions, game, send } = await rolloutFixture(dir.path);
  for (const flag of [undefined, "0", "1"]) {
    vi.stubEnv("OD_ACCOUNT_ROLLOUT", flag);
    if (flag === "1") game.current.rules = [{ kind: "internal" }];
    using server = await productionFixture(bothMounts, gatewayOptions);
    const result = await server.read("/studios/game", documentHeaders);
    expect(result.body).toContain(game.previous);
  }
  expect(send).not.toHaveBeenCalled();
});

it("limits pending account checks per mount and recovers when the requests finish", async () => {
  const gate = Promise.withResolvers<void>();
  const send = vi.fn<NonNullable<GatewayOptions["fetch"]>>(async () => {
    await gate.promise;
    return Response.json(verified);
  });
  const check = accountRollout(send, overlay.motion, host, true);
  const request = new Request(overlay.origin + "/motion", { headers: documentHeaders });
  const pending = Array.from({ length: 32 }, () => check(request));
  expect(await check(request)).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(32);
  gate.resolve();
  await Promise.all(pending);
  expect(await check(request)).toEqual({ routingAccount: verified.user.appUserId });
});

it("pairs the sm listener with both registered Test services and pointer partitions", () => {
  const sm = targets.sm;
  const registered = registryFor(sm);
  expect(matchesRehearsalRegistry(registered, "sm")).toBe(true);
  expect(matchesRehearsalRegistry(registered, "cover")).toBe(false);
  expect(matchesRehearsalRegistry(rehearsal, "sm")).toBe(false);
  const mixed = { ...options("shell", "fingerprint"), registry: registered, motionPointer };
  const cover = readProductionSite()!;
  expect(() => productionRequestListener(mixed, cover, false)).toThrow("Invalid Test site");
  stubOrigins(sm);
  const headers = readShellHeaders();
  const base = { ...mixed, shellHeaders: headers };
  vi.stubEnv("OD_TEST_SITE_HOST", new URL(studioTestGateway).host);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify(config));
  const site = readProductionSite()!;
  expect(site.testTarget).toBe("sm");
  expect(siteMount(site)).toMatchObject({
    exitOrigin: studioLegacyTestOrigin,
    gameService: sm.service,
  });
  expect(() => productionRequestListener(base, site, false)).not.toThrow();
  for (const shellHeaders of [
    { ...headers, gameStorageOrigin: overlay.storage },
    { ...headers, preconnectOrigins: [overlay.motionPreview] },
  ])
    expect(() => productionRequestListener({ ...base, shellHeaders }, site, false)).toThrow(
      "Invalid Test site dependencies",
    );
  const incomplete: GatewayOptions = { ...base };
  delete incomplete.motionPointer;
  expect(() => productionRequestListener(incomplete, { ...site, motion: false }, false)).toThrow(
    "Invalid Test site",
  );
  for (const invalid of [
    rehearsal,
    { ...registered, motionTestPartition: TEST_MOTION_PARTITION },
    { ...registered, gameTestPartition: overlay.partition },
    ...rehearsal.products.map((product) => ({
      ...registered,
      products: registered.products.map((p) => (p.name === product.name ? product : p)),
    })),
  ])
    expect(() => productionRequestListener({ ...base, registry: invalid }, site, false)).toThrow(
      "Invalid Test site",
    );
  expect(() => productionRequestListener({ ...base, deployment: "prod" }, site, false)).toThrow(
    "Invalid Test site",
  );
  expect(() => productionRegistry(registered)).toThrow("Invalid production product registry");
  const unpartitioned = { ...registered };
  delete unpartitioned.motionTestPartition;
  delete unpartitioned.gameTestPartition;
  expect(() => productionRegistry(unpartitioned)).toThrow("Invalid production product registry");
  const table = "refly-test-od-release-pointers";
  const motion = (env: string) => motionTestKey(sm.motionPartition, env, table, "us-east-1");
  const game = (env: string) => gamePointerApp("game", sm.partition, env, table, "us-east-1");
  expect(motion("test")).toBe("motion-mount-sm-28c51f5b");
  expect(game("test")).toBe("game-mount-sm-28c51f5b");
  expect(() => motion("prod")).toThrow("Invalid Test Motion pointer");
  expect(() => game("prod")).toThrow("Invalid fixed Test Game pointer");
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(readProductionSite).toThrow("Invalid Test site");
});
