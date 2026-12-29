import { accountRollout } from "./account-rollout.ts";
import { BlockList } from "node:net";
import { motionMount } from "../../../registry/shell-mount.ts";
import { ogsdOrigin } from "../../../registry/ogsd-game.ts";
import { TEST_MOTION_PARTITION, motionReleaseBase } from "../../../registry/motion-delivery.ts";
import { mountedReader } from "./game-mount.ts";
import { laneGame } from "./ogsd.ts";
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
  ["OD_TEST_SITE_HOST", "open-design.powerformer.net"],
  ["OD_TEST_SITE_HOST", "studio-origin.open-design.powerformer.net"],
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

const design = "http://opendesign-api.open-design.svc.cluster.local";
const tv = "http://opentv-api.open-design.svc.cluster.local";
const fixedGame = "http://opengame-api.open-design.svc.cluster.local";

it.each([
  [design, tv, fixedGame],
  [design, undefined, fixedGame],
  [undefined, tv, fixedGame],
  [undefined, undefined, overlay.service],
  [
    "http://opendesign-api.opendesign.svc.cluster.local",
    "http://opentv-api.opentv.svc.cluster.local",
    overlay.service,
  ],
  [tv, design, overlay.service],
] as const)(
  "selects Game on shared Test with Design=%s and OpenTV=%s",
  (first, second, expected) => {
    vi.stubEnv("OD_PROD_MOTION_MOUNT", "0");
    vi.stubEnv("OD_PROD_GAME_MOUNT", "0");
    vi.stubEnv("OD_DESIGN_UPSTREAM_URL", first);
    vi.stubEnv("OD_OPENTV_UPSTREAM_URL", second);
    expect(siteMount(readProductionSite()!)).toMatchObject({
      exitOrigin: "https://apps.open-design.powerformer.net",
      gameService: expected,
    });
  },
);

it("rejects invalid shared Test settings even with a Fixed Test upstream", () => {
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", design);
  vi.stubEnv("OD_OPENTV_UPSTREAM_URL", tv + "/api");
  expect(readProductionSite).toThrow("OD_OPENTV_UPSTREAM_URL");
  vi.stubEnv("OD_OPENTV_UPSTREAM_URL", tv);
  vi.stubEnv("OD_TEST_SITE_HOST", new URL(productionOrigin).host);
  expect(readProductionSite).toThrow("Invalid Test site settings");
});

it("keeps production Game pinned even with both Fixed Test upstreams", () => {
  vi.stubEnv("OD_TEST_SITE_HOST", undefined);
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", design);
  vi.stubEnv("OD_OPENTV_UPSTREAM_URL", tv);
  expect(siteMount(readProductionSite()!)).toMatchObject({
    exitOrigin: productionOrigin,
    gameService: "http://opengame-api.opengame.svc.cluster.local",
  });
});

it("pins the separate Fixed Test host to passthrough-only mode in Test", async () => {
  const fixed = "open-design-all-in-one.open-design.powerformer.net";
  vi.stubEnv("OD_TEST_SITE_HOST", fixed);
  using dir = tempDirectory("fixed-test-site-");
  using service = await siteUpstream((req, res) => res.end(req.headers.host));
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", service.address.origin);
  using gateway = await productionFixture(
    { forward: true, motion: false, game: false },
    options(dir.path, await documentHost(dir.path)),
  );
  expect((await gateway.read("/api/design", { host: fixed })).body).toBe(fixed);
  for (const other of [host, new URL(productionOrigin).host])
    expect((await gateway.read("/api/design", { host: other })).status).toBe(400);
  vi.stubEnv("OD_PROD_FULL_SITE", "0");
  expect(readProductionSite()).toMatchObject({ forward: false, motion: false, game: false });
  vi.stubEnv("OD_PROD_FULL_SITE", "1");
  expect(siteMount(readProductionSite()!).gameService).toBe(fixedGame);
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", design);
  vi.stubEnv("OD_OPENTV_UPSTREAM_URL", tv);
  expect(siteMount(readProductionSite()!)).toMatchObject({
    exitOrigin: "https://" + fixed,
    gameService: fixedGame,
  });
  for (const [key, value] of [
    ["OD_PROD_MOTION_MOUNT", "1"],
    ["OD_PROD_GAME_MOUNT", "1"],
    ["OD_ACCOUNT_ROLLOUT", "1"],
  ] as const) {
    vi.stubEnv(key, value);
    expect(readProductionSite).toThrow("Invalid Test site settings");
    vi.stubEnv(key, "0");
  }
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(readProductionSite).toThrow("Invalid Test site settings");
});

it("mounts only Game documents and forwards Studio scenes and bookmarks unchanged on shared Test", async () => {
  using dir = tempDirectory("test-site-");
  const input = options(dir.path, await documentHost(dir.path));
  const missing = "/studios/game/app/play/one";
  using gateway = await productionFixture(
    { forward: true, motion: true, game: true },
    input,
    (req, res) => res.writeHead(req.url === missing ? 404 : 200).end(req.url),
  );
  const rejected = await gateway.read(missing);
  expect(rejected.status).toBe(404);
  expect(rejected.body).toBe(missing);
  for (const path of [
    "/studios/game",
    "/studios/game?scene=text-to-video",
    "/studios/game?scene=image-to-video&tag=a&tag=b",
    "/studios/game/",
    "/studios/game/explore/",
    "/studios/game/editor/my%20game/?embed=1",
    "/studios/game/editor/%E6%B8%B8%E6%88%8F",
    "/studios/game/play/one",
  ]) {
    const response = await gateway.read(path);
    expect(response.status).toBe(200);
    expect(response.body).toContain(version);
  }
  for (const path of [
    "/studios/game/text-to-video",
    "/studios/game/image-to-video?model=a%2Fb&tag=x&tag=y",
    "/studios/game/editor",
    "/studios/game/play",
    "/studios/game/shorts",
    "/studios/game/future/one",
    "/studios/game/editor/%20a",
    "/studios/game/editor/a%20/",
    "/studios/game/play/a%20/",
    "/studios/game/play/bad%FF",
    "/studios/game/app",
    "/studios/game/app/explore",
    "/studios/game/app/editor/p1",
    "/studios/game/unknown?tag=a&tag=b",
    "/studios/game/app/unknown",
    "/studios/game/explore/one",
    "/studios/game/editor/one/more",
    "/studios/game/play/one/more",
    "/game/play/one",
    "/?page=game&id=old",
  ]) {
    const response = await gateway.read(path);
    expect(response.status).toBe(200);
    expect(response.body).toBe(path);
  }
});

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
  const alive = '{"ok":true}';
  expect((await read("/healthz")).body).toBe(settings.forward ? host : alive);
  expect((await read("/motion/_shell/healthz")).body).toBe(
    settings.motion && !settings.forward ? alive : legacy,
  );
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
    const policy = String(response.headers["content-security-policy-report-only"] ?? "");
    const sources = (name: string) =>
      policy
        .split("; ")
        .find((line) => line.startsWith(name + " "))
        ?.split(" ") ?? [];
    expect(sources("frame-src").includes(preview)).toBe(enabled);
    expect(sources("connect-src").includes(storage)).toBe(enabled);
    expect(sources("connect-src").includes("'self'")).toBe(enabled);
    const mountedMotion = enabled && preview === overlay.motionPreview;
    expect(sources("frame-src").includes("https://vela-api.powerformer.net")).toBe(mountedMotion);
    expect(sources("connect-src").includes("https://tracert-analytics.com/t/events")).toBe(
      mountedMotion,
    );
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

async function rehearsalOptions(shellDir: string) {
  const image = "sha256:" + "e".repeat(64);
  const fingerprint = await documentHost(shellDir);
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
  const motion = makeProduct("motion", TEST_MOTION_PARTITION);
  const game = makeProduct("game", overlay.partition);
  const input: GatewayOptions = {
    ...options(shellDir, fingerprint),
    releaseId: image,
    registry: rehearsal,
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

it("rotates Game alone with Motion still forwarded on shared Test", async () => {
  using old = tempDirectory("test-original-");
  using next = tempDirectory("test-target-");
  const { input, game } = await rehearsalOptions(old.path);
  const first = game.current.hostFingerprint[0]!;
  const second = await documentHost(next.path, "19.2.10");
  const readMotion = vi.fn<NonNullable<GatewayOptions["motionPointer"]>>(input.motionPointer);
  async function check(shellDir: string) {
    using gateway = await productionFixture(
      { forward: true, motion: false, game: true },
      { ...input, shellDir, motionPointer: readMotion },
    );
    const page = await gateway.read("/studios/game");
    expect(page.status).toBe(200);
    expect(page.body).toContain(game.previous);
    expect((await gateway.read("/motion")).headers["x-original"]).toBe("1");
  }
  for (const pair of [[first, second], [second], [second, first], [first]]) {
    game.current.hostFingerprint = pair;
    game.current.generation++;
    if (pair.includes(first)) await check(old.path);
    if (pair.includes(second)) await check(next.path);
  }
  expect(readMotion).not.toHaveBeenCalled();
});

it("serves both Test mounts on either approved host throughout rotation and rollback", async () => {
  using old = tempDirectory("test-old-");
  using next = tempDirectory("test-next-");
  const { input, game, motion } = await rehearsalOptions(old.path);
  const first = game.current.hostFingerprint[0]!;
  const second = await documentHost(next.path, "19.2.10");
  async function probe(shellDir: string) {
    using gateway = await productionFixture(
      { forward: true, motion: true, game: true },
      { ...input, shellDir },
    );
    const pages = await Promise.all([gateway.read("/studios/game"), gateway.read("/motion")]);
    return pages.map(({ status }) => status);
  }
  const both = async () => [await probe(old.path), await probe(next.path)];
  const approve = (product: typeof game, ...fingerprints: string[]) => {
    product.current.generation++;
    product.current.hostFingerprint = fingerprints;
  };
  const ready = [200, 200];
  const denied = [503, 503];
  expect(await both()).toEqual([ready, denied]);
  approve(game, first, second);
  expect(await both()).toEqual([ready, [200, 503]]);
  approve(motion, first, second);
  expect(await both()).toEqual([ready, ready]);
  for (const product of [game, motion]) approve(product, second);
  expect(await both()).toEqual([denied, ready]);
  for (const product of [game, motion]) approve(product, second, first);
  expect(await both()).toEqual([ready, ready]);
  for (const product of [game, motion]) approve(product, first);
  expect(await both()).toEqual([ready, denied]);
});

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

it("serves Game source, downloads and covers through the active shared site", async () => {
  using dir = tempDirectory("test-site-");
  const input = options(dir.path, await documentHost(dir.path));
  const files = [
    ["/games/demo/play/index.html?r=1", "text/html", "empty"],
    ["/games/demo/play/%E6%B8%B8%E6%88%8F/my%20game.jsx?r=1", "application/javascript", "empty"],
    [
      "/super-agent/chats/ba630373-140d-4b5a-b314-0730212276a0/export",
      "application/zip",
      "document",
    ],
    ["/games/external-cover/ext-arcade-1", "image/webp", "image"],
  ] as const;
  const send = vi.fn<NonNullable<GatewayOptions["fetch"]>>(async (request) => {
    if (request.url === overlay.service + "/auth/me")
      return Response.json({ ...verified, user: { ...verified.user, id: "owner" } });
    const file = files.find(([path]) => request.url === overlay.service + "/cloud-api" + path);
    if (!file) return new Response(null, { status: 404 });
    return new Response(file[0], { headers: { "content-type": file[1] } });
  });
  using site = await productionFixture(bothMounts, { ...input, fetch: send });
  for (const [path, , dest] of files) {
    const guest = dest === "image";
    const response = await site.read("/api/game" + path, {
      "sec-fetch-dest": dest,
      "sec-fetch-site": "same-origin",
      ...(guest ? {} : { cookie: documentHeaders.cookie }),
    });
    expect(response.status).toBe(200);
    expect(response.body).toBe(path);
    expect(send.mock.lastCall?.[0].headers.get("cookie")).toBe(guest ? null : "om_session=game");
  }
  expect((await site.read("/api/game/model-catalog/open", {}, "POST")).status).toBe(404);
  expect(send).toHaveBeenCalledTimes(
    files.length + files.filter(([, , dest]) => dest !== "image").length,
  );
});
