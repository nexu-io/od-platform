import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  ClientRequest,
  createServer,
  request,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { posix } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { gatewayListener } from "./gateway-listener.ts";
import { parseRegistry } from "./registry.ts";
import { gatewayRouteContract } from "./request-routes.ts";
import { afterEach, expect, it, vi } from "vitest";
import migration from "../../../registry/migration.json" with { type: "json" };
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { laneOptions, initial, laneShell } from "../../../scripts/lib/ogsd-fixture.ts";
import { laneGame } from "./ogsd.ts";
import { createGateway, type GatewayOptions } from "./app.ts";
import { readGameFullSite, readMotionMount, readShellHeaders } from "./env.ts";
import { gameFullSite } from "./game-full-site.ts";
import { gameFullSiteRoute } from "./game-full-site-route.ts";
import { motionServicePath } from "./motion-mount.ts";
import { finishPendingRequests, observeRequest, completionLog } from "./request-observation.ts";

vi.mock(import("./env.ts"), async (original) => ({
  ...(await original()),
  observationEnv: "prod" as const,
}));

const mount = {
  exitOrigin: "https://opengame-ogsd.powerformer.net",
  mountBase: "/motion",
  servicePrefix: "/motion/_svc",
  shellAssetPrefix: "/motion/_shell",
  gameService: "http://game.internal",
};
const discovery = [
  "/.well-known/oauth-authorization-server/motion/_svc",
  "/.well-known/oauth-protected-resource/motion/_svc/mcp",
] as const;
const cidrs = "127.0.0.1/32";
const alb = "10.0.0.0/24, 10.0.1.0/24";
const cloudflare = "203.0.113.0/24, 2001:db8:1::/48";
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return new URL("http://127.0.0.1:" + (server.address() as AddressInfo).port);
}

async function fixture(
  handler: RequestListener,
  enabled = true,
  observe = false,
  proxies = cidrs,
  configuration = mount,
  overrides?: GatewayOptions,
) {
  const game = createServer(handler);
  const upstream = await listen(game);
  const cover = overrides?.mount?.testOverlay;
  vi.stubEnv(
    "OD_GAME_FULL_SITE_URL",
    cover ? overlay.service : enabled ? upstream.origin : undefined,
  );
  vi.stubEnv("OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS", cover ? undefined : proxies);
  vi.stubEnv("OD_GAME_FULL_SITE_ALB_CIDRS", cover ? proxies : alb);
  vi.stubEnv("OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS", cloudflare);
  const config = readGameFullSite(overrides?.mount ?? configuration);
  let draining = false;
  const site = config && gameFullSite({ ...config, upstream }, () => draining);
  const handle = gatewayListener(
    {
      registry: { products: [{ name: "motion", serviceUrl: "http://motion.internal" }] },
      mount: configuration,
      fetch: async (req) => new Response(req.url),
      ...overrides,
      ...(overrides && config && { ogsdTrusted: config.trusted }),
    },
    false,
  );
  const gateway = createServer((req, res) => {
    if (observe) observeRequest(req, res, { env: "test" }, undefined);
    if (!site?.handle(req, res)) return handle(req, res);
  });
  if (site) {
    cleanup.push(site.close);
    gateway.on("upgrade", site.upgrade);
  }
  const address = await listen(gateway);
  function start(path: string, method = "GET", headers: Record<string, string> = {}) {
    return request(address, {
      method,
      path,
      headers: {
        host: new URL(cover ? overlay.origin : mount.exitOrigin).host,
        ...(cover && trustedHeaders),
        ...headers,
      },
    });
  }
  async function read(path: string, method = "GET", headers: Record<string, string> = {}) {
    const req = start(path, method, headers);
    const result = once(req, "response");
    req.end();
    const [response] = (await result) as [IncomingMessage];
    return { status: response.statusCode, headers: response.headers, data: await buffer(response) };
  }
  return {
    read,
    start,
    game,
    address,
    drain: () => {
      draining = true;
    },
    close: site?.close,
  };
}

it("defaults off and requires a mounted, distinct, bare HTTP(S) origin", () => {
  expect(readGameFullSite(mount)).toBeUndefined();
  for (const value of [
    "bad",
    "ftp://game",
    mount.exitOrigin,
    "http://opengame-ogsd.powerformer.net",
    "https://opengame-ogsd.powerformer.net.",
    "http://opengame-ogsd.powerformer.net.:4173",
    "https://user@game",
    "http://game/",
    "http://game?q",
  ]) {
    vi.stubEnv("OD_GAME_FULL_SITE_URL", value);
    expect(() => readGameFullSite(mount)).toThrow("OD_GAME_FULL_SITE_URL");
  }
  vi.stubEnv("OD_GAME_FULL_SITE_URL", "https://game.internal");
  expect(() => readGameFullSite(undefined)).toThrow("Motion mount");
  for (const invalid of [
    undefined,
    "",
    "1.2.3.4",
    "0.0.0.0/0",
    "::/0",
    "::/129",
    "10.0.0.0/33",
    "10.0.0.0/8/1",
    "::1/128,",
    "fe80::1%eth0/64",
  ]) {
    vi.stubEnv("OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS", invalid);
    expect(() => readGameFullSite(mount)).toThrow("OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS");
  }
  vi.stubEnv("OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS", cidrs);
  expect(() => readGameFullSite(mount)).toThrow("OD_GAME_FULL_SITE_ALB_CIDRS");
  vi.stubEnv("OD_GAME_FULL_SITE_ALB_CIDRS", alb);
  expect(() => readGameFullSite(mount)).toThrow("OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS");
  vi.stubEnv("OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS", cloudflare);
  expect(readGameFullSite(mount)?.upstream.origin).toBe("https://game.internal");
});

const handler: RequestListener = (req, res) => res.end(req.url);

it("preserves the mounted listener output and forwards only the complementary routes when enabled", async () => {
  const off = await fixture(handler, false);
  const on = await fixture(handler);
  for (const path of [
    "/motion",
    "/motion/",
    "/motion/project.name",
    "/motion/%E6%96%87%E4%BB%B6%20v2.txt",
    "/motion/_svc/api/projects/abc/files/100%25.png",
    "/motion/_svc/api/projects/abc/files/%E6%96%87%E4%BB%B6%20v2.txt",
    "/motion/_svc/api/projects/abc/file-source?path=file%23name%3F.txt",
    "/motion/_shell/healthz",
    "/motion/_shell/readyz",
    "/motion/_shell/session",
    "/motion/_svc/install.md?x=1",
    ...discovery,
  ]) {
    const before = await off.read(path);
    const after = await on.read(path);
    expect(after.status).toBe(before.status);
    expect(after.data).toEqual(before.data);
    expect(after.headers["content-type"]).toEqual(before.headers["content-type"]);
  }
  for (const path of [
    "/",
    "/motionary",
    "/motionx",
    "/motion%20/foo",
    "/foo/a%2fb/%2e%2e/%2e%2e/motionary",
    "/motion-api/publish/wechat/state/a%2Fb/confirm-upload",
    "/motion-api/games/abc/play/100%25.txt",
    "/motion-api/games/abc/play/a%5Cb.js",
    "/motion-api/games/abc/play/file%2Etxt",
    "/motionx/a%2Fb",
    "/xmotion/a%25b",
    "/a/motion-b/file%2Etxt",
    "/api/motion",
    "/motion-api/games/abc/play/%E6%96%87%E4%BB%B6%20v2.txt?name=a%2Fb&next=%252E",
    "/motion-api/.config/.hidden",
    "/motion-api/games/a%20b/%23%40%26.txt",
    "/motion-api/games/abc/play/index.html?name=%2f%25%6dotion",
    "/motion;v=1",
    "/a/..;/motion",
    "/assets/%E6%96%87%E4%BB%B6%20v2%2Etxt",
    "/files/.config/100%25.json",
    "/game//assets/%2Ehidden?path=//motion",
    "/foo/a%2fb/%2e%2e/%2e%2e/game",
    "/foo/a%5cb/%2E./../game?file=release%2Enotes",
    "/assets/bundle%2Ejs?next=/motion",
    ...migration.paths,
    ...migration.prefixes,
    ...migration.legacyApiSegments.map((segment) => "/api/" + segment),
    "/auth",
    "/oauth",
    "/connect",
    "/mcp",
    "/mcp-ui",
    "/.well-known",
    ...discovery.map((x) => x + "/"),
    "/studios/game/play",
    "/healthz",
    "/readyz",
    "/__od/registry",
    "/assets/app.js",
    "/install.md",
    "/game/play",
  ]) {
    expect((await off.read(path)).status).toBe(404);
    expect((await on.read(path)).data.toString()).toBe(path);
  }
  on.drain();
  for (const headers of [undefined, upgradeHeaders]) {
    const result = await on.read("/", "GET", headers);
    expect(result.status).toBe(503);
    expect(result.headers.connection).toBe("close");
  }
});

const controlsAndSpace = Array.from({ length: 33 }, (_, byte) => byte);
const ambiguousPaths = [
  "/Motion",
  "/%6dotion",
  "//motion",
  "//example.test/motion/_shell/session",
  "/motion%2F_svc",
  "/motion%255c_svc",
  "/a/../motion",
  "/./motion//../_svc/api/projects",
  "/a/../motion//../_shell/session",
  "/a/../motion//../foo",
  "/./motion//..",
  "/a/../.well-known/oauth-authorization-server/motion//../_svc",
  "/foo/a%2fb/%2e%2e/%2e%2e/motion//%2e%2e/_svc/api/projects",
  "/./motion/\\../_svc/api/projects",
  "/foo/a%2fb/%2e%2e/%2e%2e/motion",
  "/foo/a%2fb/%2e%2e/%2e%2e/motion/_svc/api/projects",
  "/foo/a%2fb/%2e%2e/%2e%2e/.well-known/oauth-authorization-server/motion/_svc",
  "/foo/a%2fb/%2e./../motion",
  "/foo/a%5cb/%2e%2e/%2e%2e/motion",
  "/foo/a%2Fb/.%2E/%2E%2e/motion/_shell/session",
  "/foo/a%252fb/%252E%252e/%252e%252E/%256dotion",
  "/foo/a%2fb/../../%6dotion",
  "/foo/a%2fb/../../%6dotion/_svc/api/projects",
  "/foo/a%5cb/../../%6dotion/_svc/mcp",
  "/foo/a%2fb/../../.well-known/oauth-authorization-server/%6dotion/_svc",
  "/foo/a%252fb/../../%256dotion/_shell/session",
  "/a/%2e%2e/MOTION",
  "/motion/../auth",
  "/motion//_svc",
  "/motion/%5fsvc/auth",
  "/motion/_SVC/auth",
  "/motion/_svc/auth/%6cogout",
  "/motion/_svc/auTH/Login",
  "/motion/_svc/a/../auth/logout",
  "/motion/_svc/a%2Fb",
  "/motion/_svc/%252e",
  "/.well-known/oauth-authorization-server/%6dotion/_svc",
  discovery[1].toUpperCase(),

  "/a/b%2f../../motion",
  "/a/b%2f../../motion/_svc/api/projects",
  "/a/b%2f../../motion/_shell/session",
  "/a/b%2f../../.well-known/oauth-authorization-server/motion/_svc",
  "/a/b%5c../../motion",
  "/a/%2f../../motion",
  "/a/%252e%252e/../motion",
  "/a/%252e%252e/../motion/_svc/api/projects",
  "/a/%252e%252e/%2e%2e/motion",
  "//%6dotion/%2f../_svc",

  "/a/../%6dotion/%2e/../_svc/api/projects",
  "/./%6dotion/%2e/..",
  "//%6dotion/%2e%2e/_svc",
  "/a/y%252fz/%252e%252e/../%256dotion",
  "/a/b%2f../../y%252fz/../c%252f../motion",
  "/y%2fz/../a/b%252f../%252e%252e/motion",

  "/motion/project%2Ename",
  "/motion/%E6%96%87%E4%BB%B6%20v2%2Etxt",
  "/motion-api/x/motion%2Fy",
  "/a/%6dotion/..",
  "/a/MOTION%2f_svc",

  "/m%09otion",
  "/m%0aotion/_svc/api/projects",
  "/%09motion",
  "/motion%0d/_svc/auth/login",
  "/m%2509otion/_svc/api/projects",
  "/a/../m%09otion/_svc/api/projects",
  "/.well-known/oauth-protected-resource/m%09otion/_svc/mcp",

  "/motion%3f",
  "/motion%3fa",
  "/motion%23/foo",
  "/%6dotion%3fx",
  "/a/../motion%3fx",
  "/motion%253fx",
  "/motion%2523x",
  "/a/b%2f../../motion%3fa",

  ...controlsAndSpace.map((byte) => "/motion%" + byte.toString(16).padStart(2, "0")),
  "/motion%2520",
  "/%6dotion%20",

  "/a/.%09./motion/_svc/api/projects",
  "/a/%09../motion/_svc/api/projects",
  "/%09/x/motion/_svc/api/projects",
  "/.well-known/oauth-authorization-server/motion/_svc%3fx",
  "/.well-known/oauth-authorization-server/motion/_svc%20",
  "/.well-known/oauth-authorization-server/motion/_s%09vc",
  "/.well-known/oauth-protected-resource/motion/_svc/mcp%23x",

  "/motion/_svc/api/projects/abc/files/a%23b.txt",
  "/motion/_svc/api/projects/abc/files/a%3Fb.txt",
  "/motion/_svc/api/projects/abc/files/100%25ab.png",
  "/motion/_svc/api/projects/abc/files/end%20",
  "/motion/_svc/api/projects/abc/files/50%2520off.png",

  "/%6%09dotion",
  "/%%096dotion",
  "/%6%0adotion",
  "/%6%0ddotion",
  "/m%6%09ftion/_svc/api/projects",
  "/%6%09dotion/_shell/session",
  "/motion%2%09f_svc/api/projects",
  "/motion%5%09c_svc/api/projects",
  "/motion%3%09fx",
  "/motion%2%093x",
  "/motion%2%090",
  "/%6%2509dotion",
  "/%25%096dotion",
  "/%256%09dotion",
  "/%2%0956dotion",
  "/motion%25%092f_svc/api/projects",
  "/motion%252%09f_svc/api/projects",
  "/motion%253%09fx",
  "/.well-known/oauth-authorization-server/%6%09dotion/_svc",
  "/.well-known/oauth-protected-resource/%6%09dotion/_svc/mcp",
  "/a/../%6%09dotion/_svc/api/projects",

  "/motion%20%3f",
  "/motion%20%3fa",
  "/motion%20%23a",
  "/motion%00%3fa",
  "/motion%1f%23a",
  "/motion%20%253fa",
  "/motion%2520%3fa",
  "/motion%2520%253fa",
  "/%6dotion%20%3fa",
  "/a/../motion%20%3fa",

  "/motion%20/.",
  "/motion%20/a/..",
  "/motion%00/.",
];

it("rejects ambiguous ownership before forwarding and retains mounted service checks", async () => {
  const game = vi.fn<RequestListener>((_req, res) => res.end());
  const { read } = await fixture(game);
  for (const path of ambiguousPaths) {
    expect((await read(path)).status).toBe(400);
  }
  expect(game).not.toHaveBeenCalled();
});

it("rejects raw controls and terminal spaces in the route decision", () => {
  for (const byte of controlsAndSpace) {
    expect(gameFullSiteRoute("/motion" + String.fromCharCode(byte), mount)).toBe("invalid");
  }
  for (const target of [
    "/m\totion",
    "/m\notion",
    "/m\rotion",
    "/motion/\u007f",
    "/%6\tdotion",
    "/%\t6dotion",
    "/%6\ndotion",
    "/%6\rdotion",
    "/motion%2\tf_svc/api/projects",
    "/motion %3fa",
    "/motion\u0000%3fa",
    "/MOTION //%252e",
  ]) {
    expect(gameFullSiteRoute(target, mount)).toBe("invalid");
  }
});

it("allows a literal percent in Motion filenames unless it starts another escape", () => {
  const files = "/motion/_svc/api/projects/abc/files/";
  for (const name of ["100%25.png", "100%25", "100%25A", "100%25G2", "a%20b.txt"]) {
    expect(gameFullSiteRoute(files + name, mount)).toBe("service");
  }
  for (const name of ["100%2500", "100%25fe.png", "100%25AF", "a%7fb", "a%00b", "end%20"]) {
    expect(gameFullSiteRoute(files + name, mount)).toBe("invalid");
  }
});

it("keeps every reserved route under a complete mount segment", () => {
  for (const path of [mount.servicePrefix, mount.shellAssetPrefix, ...discovery]) {
    expect(path + "/").toContain(mount.mountBase + "/");
  }
});

it("requires canonical segments when the decoded path contains the complete mount", () => {
  for (const segment of [".", "..", "a//b", "a\\b", "%", "%xx", "%2525"]) {
    expect(gameFullSiteRoute("/api/" + segment + "/Motion", mount)).toBe("invalid");
  }
  for (const char of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.-_~/\\#?") {
    const escape = "%" + char.charCodeAt(0).toString(16);
    expect(gameFullSiteRoute("/api/motion/file" + escape, mount)).toBe("invalid");
  }
  expect(gameFullSiteRoute("/api/%256dotion", mount)).toBe("invalid");
  expect(gameFullSiteRoute("/api/%252525256dotion", mount)).toBe("invalid");
  expect(gameFullSiteRoute("//[invalid/path", mount)).toBe("upstream");
  expect(gameFullSiteRoute("/game//a/../file%25?name=motion", mount)).toBe("upstream");
});

function previousOwner(path: string) {
  if (motionServicePath(path, mount)) return "service";
  if (path === mount.shellAssetPrefix || path.startsWith(mount.shellAssetPrefix + "/"))
    return "shell";
  if (path === mount.mountBase || path.startsWith(mount.mountBase + "/")) return "mount";
  return "upstream";
}

function decodeTestLayer(path: string) {
  return path.replace(/%([\da-f]{2})/giu, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function routeAt287ef810(target: string) {
  if (!target.startsWith("/") || target.includes("#")) return "invalid";
  const raw = target.split("?", 1)[0] ?? "";
  const original = previousOwner(raw);
  let candidates = new Set([raw]);
  for (let depth = 0; depth < 5; depth++) {
    const next = new Set<string>();
    for (const path of candidates) {
      const slashes = path.replaceAll("\\", "/");
      const normalized = posix.normalize(slashes);
      if (original !== "upstream" && normalized !== path) return "invalid";
      const variants = new Set([path, normalized]);
      const dots = slashes.replace(/%2e/giu, ".");
      if (dots !== slashes) variants.add(posix.normalize(dots));
      for (const variant of variants) {
        if (previousOwner(variant.toLowerCase()) !== original) return "invalid";
        const decoded = decodeTestLayer(variant);
        if (decoded !== variant) next.add(decoded);
      }
    }
    if (!next.size) return original;
    candidates = next;
  }
  return "invalid";
}

function motionAfterNormalization(target: string) {
  const path = new URL(target, mount.exitOrigin).pathname;
  return (
    path === "/motion" || path.startsWith("/motion/") || discovery.some((value) => value === path)
  );
}

it("preserves prior routing exclusions and checks URL parsing before and after decoding", () => {
  const parts = [
    "/",
    "//",
    ".",
    "..",
    "%2e",
    "%2E",
    "%252e",
    "%252e%252e",
    "b%2f..",
    "b%5c..",
    "y%252fz",
    "b%252f..",
    "c%252f..",
    "y%2fz",
    "%6dotion",
    "%256dotion",
    "%2f",
    "%5c",
    "\\",
    "motion",
    "_svc",
    "_shell",
    ".well-known",
  ];
  const forwarded: string[] = [];
  const notRejected: string[] = [];
  let checked = 0;
  let previous = 0;
  let decodedFirst = 0;
  function check(target: string, requireInvalid = false) {
    const priorExclusion = routeAt287ef810(target) !== "upstream";
    const parsed = motionAfterNormalization(target);
    const decoded = motionAfterNormalization(decodeTestLayer(target));
    if (priorExclusion) previous++;
    if (parsed) checked++;
    if (decoded && !parsed) decodedFirst++;
    if (!priorExclusion && !parsed && !decoded && !requireInvalid) return;
    const route = gameFullSiteRoute(target, mount);
    if (requireInvalid && route !== "invalid") notRejected.push(target);
    if (route === "upstream") forwarded.push(target);
  }
  for (const a of parts) {
    for (const b of parts) {
      for (const c of parts) {
        const middle = [a, b, c].join("/");
        for (const target of [
          "/./motion/" + middle,
          "/a/" + middle + "/motion",
          "/a/" + middle + "/%256dotion",
          "/a/b%2f../../" + middle + "/motion",
          "/y%2fz/../" + middle + "/motion",
          "/a/../%6dotion/" + middle + "/_svc/api/projects",
          "/./" + middle + "/motion/_svc",
          "/./" + middle + "/motion/_shell",
          ...discovery.map((path) => "/./" + middle + path),
        ]) {
          check(target);
        }
      }
    }
  }
  for (const byte of [...controlsAndSpace, 0x23, 0x3f, 0x7f]) {
    const escape = "%" + byte.toString(16).padStart(2, "0");
    for (const target of [
      "/m" + escape + "otion",
      "/" + escape + "motion",
      "/motion" + escape,
      "/motion" + escape + "x",
      "/motion" + escape + "/_svc",
      "/a/../motion" + escape + "x",
      "/a/." + escape + "./motion/_svc",
      "/a/" + escape + "../motion/_svc",
      "/" + escape + "/x/motion/_svc",
      discovery[0] + escape,
      discovery[0] + escape + "x",
      discovery[0].replace("_svc", "_s" + escape + "vc"),
      discovery[1] + escape + "x",
    ])
      check(target);
  }
  for (const gap of ["\t", "\n", "\r", "%09", "%0a", "%0d"]) {
    for (const at of [1, 2]) {
      const split = "%6d".slice(0, at) + gap + "%6d".slice(at);
      check("/" + split + "otion", true);
    }
  }
  for (const byte of controlsAndSpace) {
    const escape = "%" + byte.toString(16).padStart(2, "0");
    for (const delimiter of ["%3f", "%23"]) {
      check("/motion" + escape + delimiter + "a", true);
    }
  }
  expect(forwarded).toEqual([]);
  expect(notRejected).toEqual([]);
  expect(checked).toBeGreaterThan(2000);
  expect(previous).toBeGreaterThan(2000);
  expect(decodedFirst).toBeGreaterThan(0);
});

it("limits the raw path to 8 KiB for both HTTP and upgrades without counting the query", async () => {
  const events = forwardEvents();
  const { read } = await fixture(handler, true, true);
  const path = "/".padEnd(8192, "a");
  const target = path + "?next=/motion";
  expect((await read(target)).data.toString()).toBe(target);
  for (const headers of [undefined, upgradeHeaders]) {
    const result = await read(path + "a", "GET", headers);
    expect(result.status).toBe(414);
    const id = result.headers["x-od-request-id"];
    expect(id).toBeTruthy();
    expect(events().at(-1)).toMatchObject({ request_id: id, status: 414, upstream_status: null });
    expect((await read("/motion/" + path, "GET", headers)).status).toBe(414);
  }
});

it.each([
  ["nested escapes", ("/game" + "/file%2525252Ejs//a%2525252Fb".repeat(300)).slice(0, 8192)],
  ["interior spaces", "/" + " ".repeat(8190) + "x"],
])("bounds routing time for an 8 KiB path with %s", (_, target) => {
  expect(Buffer.byteLength(target)).toBe(8192);
  expect(gameFullSiteRoute(target, mount)).toBe("upstream");
  const times = Array.from({ length: 31 }, () => {
    const start = performance.now();
    gameFullSiteRoute(target, mount);
    return performance.now() - start;
  });
  expect(times.toSorted((a, b) => a - b)[15]).toBeLessThan(5);
});

it("preserves the raw target and public origin, isolating Motion cookies", async () => {
  const { read } = await fixture((req, res) =>
    res.end(JSON.stringify([req.method, req.url, req.headers])),
  );
  const path = "/auth//a/../%2fb%20c?x=a+b&x=%2F&&empty=";
  const response = await read(path, "PATCH", {
    cookie: "om_session=a; omm_session=b; omm_other=c; __Secure-od-motion-id=x; preference=y",
    "x-forwarded-host": "untrusted",
    "x-forwarded-proto": "http",
    forwarded: "host=untrusted",
    "cf-connecting-ipv6": "untrusted",
    "x-original-host": "untrusted",
    "x-host": "untrusted",
    "x-client-ip": "untrusted",
    "true-client-ip": "untrusted",
    range: "bytes=2-4",
  });
  expect(response.data.toString()).not.toContain("untrusted");
  expect(JSON.parse(response.data.toString())).toEqual([
    "PATCH",
    path,
    expect.objectContaining({
      host: "opengame-ogsd.powerformer.net",
      "x-forwarded-host": "opengame-ogsd.powerformer.net",
      "x-forwarded-proto": "https",
      cookie: "om_session=a; preference=y",
      range: "bytes=2-4",
    }),
  ]);
});

const reflectIp: RequestListener = (req, res) =>
  res.end(JSON.stringify([req.headers["x-forwarded-for"], req.headers["x-real-ip"]]));

it("pins ingress, ALB and Cloudflare positions before replacing both client IP headers", async () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { read } = await fixture(reflectIp);
  const valid = "192.0.2.10, 203.0.113.7, 10.0.0.2";
  for (const [chain, reported, expected] of [
    ["198.51.100.8, " + valid, "192.0.2.10", "192.0.2.10"],
    ["198.51.100.9, 192.0.2.10, 2001:db8:1::2, ::ffff:10.0.1.2", undefined, "192.0.2.10"],
    ["2001:db8::5, 203.0.113.2, 10.0.1.1", "2001:0db8::5", "2001:db8::5"],
    ["::ffff:c000:20a, 203.0.113.7, 10.0.0.2", "192.0.2.10", "192.0.2.10"],
    [valid, "::ffff:192.0.2.10", "192.0.2.10"],
    [valid, "192.0.2.11", "0.0.0.0"],
    ["192.0.2.10, 10.0.0.1, 203.0.113.2", undefined, "0.0.0.0"],
    ["192.0.2.10, 203.0.113.2, 10.0.2.2", undefined, "0.0.0.0"],
    ["192.0.2.10, 2001:db8:2::1, 10.0.0.1", undefined, "0.0.0.0"],
    ["unknown, 203.0.113.2, 10.0.0.1", undefined, "0.0.0.0"],
    ["198.51.100.9, , 203.0.113.2, 10.0.0.1", undefined, "0.0.0.0"],
    ["203.0.113.2, 10.0.0.1", undefined, "0.0.0.0"],
    ["", undefined, "0.0.0.0"],
  ] as const) {
    const result = await read("/oauth/register", "POST", {
      "x-forwarded-for": chain,
      "x-real-ip": "198.51.100.7",
      ...(reported && { "cf-connecting-ip": reported }),
    });
    expect(JSON.parse(result.data.toString())).toEqual([expected, expected]);
  }
  const field = expect.any(String);
  const fields = { request_id: field, reason: field, hop: field, hop_class: field };
  expect(warnings.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
    Array.from({ length: 8 }, (_, index) => ({
      event: "game_unknown_client_ip",
      total: index + 1,
      ...fields,
    })),
  );
  const direct = await fixture(reflectIp, true, false, "10.0.0.0/8");
  const result = await direct.read("/", "GET", { "x-forwarded-for": valid });
  expect(JSON.parse(result.data.toString())).toEqual(["0.0.0.0", "0.0.0.0"]);
});

it("retains status, redirects, cookie lines, cache validators and wire compression without shell headers", async () => {
  const bytes = gzipSync("Game");
  const cookies = ["om_session=a; Path=/; Secure", "other=b; HttpOnly"];
  const { read } = await fixture((req, res) => {
    res.sendDate = false;
    res.writeHead(Number(req.url?.slice(1)), {
      "Set-Cookie": cookies,
      "X-OD-Request-Id": "untrusted-upstream",
      Location: "/next?token=%2F",
      ETag: '"abc"',
      "Cache-Control": "private, max-age=42",
      "Content-Encoding": req.headers["accept-encoding"] ?? "identity",
      "Content-Length": bytes.length,
    });
    res.end(bytes);
  });
  for (const [status, method] of [
    [302, "GET"],
    [404, "GET"],
    [206, "GET"],
    [200, "HEAD"],
    [304, "GET"],
  ] as const) {
    const response = await read("/" + status, method, { "accept-encoding": "gzip" });
    expect(response.status).toBe(status);
    expect(response.headers).toMatchObject({
      "set-cookie": cookies,
      location: "/next?token=%2F",
      etag: '"abc"',
      "cache-control": "private, max-age=42",
      "content-encoding": "gzip",
      "content-length": String(bytes.length),
    });
    expect(response.headers["x-od-request-id"]).toMatch(/^[a-f0-9-]{36}$/u);
    for (const name of ["content-security-policy", "date", "x-frame-options"])
      expect(response.headers[name]).toBeUndefined();
    expect(response.data).toEqual(method === "HEAD" || status === 304 ? Buffer.alloc(0) : bytes);
  }
});

it.each([false, true])(
  "streams 101 MiB with backpressure (overlay %s)",
  async (cover) => {
    const first = Promise.withResolvers<void>();
    const { start } = await transport(cover, (req, res) => {
      let count = 0;
      req.on("data", (chunk: Buffer) => {
        count += chunk.length;
        first.resolve();
      });
      req.on("end", () => res.end(String(count)));
    });
    const upload = start("/upload", "PUT");
    const result = once(upload, "response");
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 101; i++) {
      if (!upload.write(chunk)) await once(upload, "drain");
      if (i === 0) await first.promise;
    }
    upload.end();
    const [response] = (await result) as [IncomingMessage];
    expect(await text(response)).toBe(String(chunk.length * 101));
  },
  15000,
);

it.each([false, true])("streams SSE and cancels on disconnect (overlay %s)", async (cover) => {
  const timeout = vi.spyOn(ClientRequest.prototype, "setTimeout");
  const closed = Promise.withResolvers<void>();
  const next = Promise.withResolvers<ServerResponse>();
  const { start } = await transport(cover, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data: first\n\n");
    next.resolve(res);
    res.once("close", () => closed.resolve());
  });
  const req = start("/events");
  const result = once(req, "response");
  req.end();
  const [response] = (await result) as [IncomingMessage];
  response.setEncoding("utf8");
  expect(await once(response, "data")).toEqual(["data: first\n\n"]);
  (await next.promise).write("data: second\n\n");
  expect(await once(response, "data")).toEqual(["data: second\n\n"]);
  response.destroy();
  await closed.promise;
  expect(timeout).toHaveBeenCalledWith(3_600_000, expect.any(Function));
});

const upgradeHeaders = { connection: "Upgrade", upgrade: "websocket" };

it("closes the pending upstream when the client leaves before the handshake", async () => {
  const received = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<ServerResponse>();
  const { start } = await fixture((_req, res) => {
    res.once("close", () => closed.resolve(res));
    received.resolve();
  });
  const req = start("/room", "GET", upgradeHeaders);
  const disconnected = once(req, "error");
  req.end();
  await received.promise;
  req.destroy();
  const [upstream] = await Promise.all([closed.promise, disconnected]);
  expect(upstream.destroyed).toBe(true);
});

it("cancels a streaming handshake rejection when the client leaves", async () => {
  const closed = Promise.withResolvers<ServerResponse>();
  const { start } = await fixture((_req, res) => {
    res.once("close", () => closed.resolve(res));
    res.writeHead(403).write("denied");
  });
  const req = start("/room", "GET", upgradeHeaders);
  const received = once(req, "response");
  req.end();
  const [response] = (await received) as [IncomingMessage];
  response.destroy();
  expect((await closed.promise).destroyed).toBe(true);
});

it("rejects framed and non-GET upgrades locally and keeps subsequent HTTP requests independent", async () => {
  const seen: string[] = [];
  const { read } = await fixture((req, res) => {
    seen.push(req.url ?? "");
    res.end("ok");
  });
  for (const [method, extra] of [
    ["GET", { "content-length": "0" }],
    ["GET", { "content-length": "50" }],
    ["GET", { "transfer-encoding": "chunked" }],
    ["POST", {}],
  ] as const) {
    const rejected = await read("/room", method, { ...upgradeHeaders, ...extra });
    expect(rejected.status).toBe(400);
    expect(rejected.headers.connection).toBe("close");
  }
  const ordinary = await read("/ordinary");
  expect(ordinary.data.toString()).toBe("ok");
  expect(seen).toEqual(["/ordinary"]);
});

it("keeps refused upgrades out of the ordinary HTTP socket pool", async () => {
  const ports: number[] = [];
  const { read } = await fixture((req, res) => {
    ports.push(req.socket.remotePort ?? 0);
    res.writeHead(req.headers.upgrade ? 403 : 200).end();
  });
  await read("/ordinary");
  expect((await read("/room", "GET", upgradeHeaders)).status).toBe(403);
  expect((await read("/ordinary")).status).toBe(200);
  expect(ports[1]).not.toBe(ports[0]);
  expect(ports[1]).not.toBe(ports[2]);
});

it("classifies mixed-case SSE media types consistently", async () => {
  const events = forwardEvents();
  const { read } = await fixture(
    (_req, res) =>
      res.writeHead(200, { "Content-Type": "Text/Event-Stream ; charset=utf-8" }).end(),
    true,
    true,
  );
  await read("/events");
  expect(events().at(-1)).toMatchObject({ route_group: "stream" });
});

it("upgrades Game sockets, preserves early frames, passes traffic both ways and closes on shutdown", async () => {
  const { game, address, close, read } = await fixture((_req, res) => res.end());
  const seen: string[] = [];
  game.on("upgrade", (req, socket) => {
    seen.push(req.url ?? "");
    const accept = createHash("sha1")
      .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n\r\n\x81\x02hi",
      "latin1",
    );
    socket.once("data", () => socket.write("\x81\x02ok", "latin1"));
    socket.on("end", () => socket.end());
  });
  expect(
    (await read("/motion/_svc/mcp", "GET", { upgrade: "websocket", connection: "Upgrade" })).status,
  ).toBe(400);
  const ws = new WebSocket("ws://" + address.host + "/room?x=a+b");
  const messages: string[] = [];
  ws.addEventListener("message", ({ data }) => {
    messages.push(data);
    if (data === "hi") ws.send("go");
    else close?.();
  });
  await once(ws, "close");
  expect(seen).toEqual(["/room?x=a+b"]);
  expect(messages).toEqual(["hi", "ok"]);
});

it("streams a refused WebSocket handshake as an HTTP response", async () => {
  const events = forwardEvents();
  const { read } = await fixture((_req, res) =>
    res.writeHead(403, { "X-Reason": "denied" }).end("forbidden"),
  );
  const result = await read("/room", "GET", { connection: "Upgrade", upgrade: "websocket" });
  expect(result.status).toBe(403);
  expect(result.data.toString()).toBe("forbidden");
  expect(result.headers["x-reason"]).toBe("denied");
  await vi.waitFor(() =>
    expect(events().at(-1)).toMatchObject({
      request_id: result.headers["x-od-request-id"],
      status: 403,
      upstream_status: 403,
    }),
  );
});

it("observes upstream status and duration and returns a short 502 on connection failure", async () => {
  const events = forwardEvents();
  const { read } = await fixture(
    (req, res) => {
      if (req.url === "/fail") req.socket.destroy();
      else res.writeHead(418).end();
    },
    true,
    true,
  );
  const ray = "0123456789abcdef-SJC";
  const root = "Root=1-67891233-abcdef012345678912345678";
  const headers = {
    "cf-ray": ray,
    "x-amzn-trace-id": root + ";Extra=PRIVATE_VALUE",
    "x-od-request-id": "PRIVATE_VALUE",
  };
  const forwarded = await read("/", "GET", headers);
  const failed = await read("/fail", "GET", headers);
  expect(forwarded.status).toBe(418);
  expect(forwarded.headers["x-od-request-id"]).not.toBe(failed.headers["x-od-request-id"]);
  expect(events()).toMatchObject(
    [forwarded, failed].map((result) => ({
      event: "http_request_completed",
      request_id: result.headers["x-od-request-id"],
      cf_ray: ray,
      alb_trace: root,
      edge_ids_verified: false,
      status: result.status,
      upstream_status: result === failed ? null : 418,
      upstream_duration_ms: expect.any(Number),
      upstream_retried: false,
      backend: "game",
    })),
  );
  expect(JSON.stringify(events())).not.toContain("PRIVATE_VALUE");
  expect(failed.headers["x-od-request-id"]).toBeTruthy();
  expect(failed.status).toBe(502);
  expect(failed.data.toString()).toBe("Bad Gateway");
});

function forwardEvents() {
  const log = vi.spyOn(completionLog, "write").mockImplementation(() => {});
  return () => log.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
}

it.each([true, false])(
  "reports new and reused Game sockets once (observation %s)",
  async (observe) => {
    const events = forwardEvents();
    const ports = new Set<number | undefined>();
    const { read } = await fixture(
      (req, res) => {
        ports.add(req.socket.remotePort);
        res.end("ok");
      },
      true,
      observe,
    );
    const first = await read("/", "GET", {
      "x-amzn-trace-id": "PRIVATE_VALUE",
      "cf-ray": "0123456789abcdef-LAX, PRIVATE_VALUE",
    });
    const second = await read("/next");
    expect(ports.size).toBe(1);
    expect(events()).toMatchObject(
      ["new", "reused"].map((socket, index) => ({
        request_id: (index ? second : first).headers["x-od-request-id"],
        cf_ray: null,
        alb_trace: null,
        upstream_status: 200,
        upstream_retried: false,
        event: observe ? "http_request_completed" : "game_forward",
        upstream_socket: socket,
        termination_reason: null,
        upstream_phase: "headers_received",
        upstream_header_wait_ms: expect.any(Number),
        request_started_at: expect.any(String),
        timestamp: expect.any(String),
      })),
    );
  },
);

it("retires idle Game sockets before a silent five-second cutoff without expiring active requests", async () => {
  const events = forwardEvents();
  const { read, game } = await fixture((req, res) => {
    res.setHeader("Keep-Alive", "max=100");
    if (req.url === "/slow") setTimeout(() => res.end("slow"), 3_500);
    else res.end("ok");
  });
  game.keepAliveTimeout = 5_000;
  game.keepAliveTimeoutBuffer = 0;
  await read("/");
  expect((await read("/slow")).data.toString()).toBe("slow");
  await delay(3_500);
  await read("/fresh");
  expect(events().map((event) => event.upstream_socket)).toEqual(["new", "reused", "new"]);
}, 10_000);

it("distinguishes a refused Game connection from a reset while waiting for headers", async () => {
  const events = forwardEvents();
  const { read, game } = await fixture((req) => req.socket.destroy(), true, true);
  await read("/reset");
  await new Promise<void>((resolve) => game.close(() => resolve()));
  await read("/refused");
  expect(events()).toMatchObject([
    {
      status: 502,
      termination_reason: "upstream_error",
      upstream_phase: "waiting_headers",
      upstream_header_wait_ms: expect.any(Number),
    },
    {
      status: 502,
      termination_reason: "upstream_connect_error",
      upstream_phase: "connecting",
      upstream_header_wait_ms: null,
    },
  ]);
});

it.each(["disconnect", "deadline"])(
  "records the first interruption during header wait (%s)",
  async (cause) => {
    const events = forwardEvents();
    const received = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const { start } = await fixture(
      (req, res) => {
        req.resume();
        req.once("end", received.resolve);
        res.once("close", closed.resolve);
      },
      true,
      true,
    );
    const req = start("/slow?query=PRIVATE_VALUE", "POST", {
      cookie: "key=PRIVATE_VALUE",
      authorization: "Bearer PRIVATE_VALUE",
    });
    const disconnected = once(req, "error");
    req.end("PRIVATE_VALUE");
    await received.promise;
    if (cause === "deadline") finishPendingRequests("drain_timeout");
    req.destroy();
    await Promise.all([disconnected, closed.promise]);
    expect(events()).toMatchObject([
      {
        outcome: "aborted",
        upstream_status: null,
        upstream_phase: "waiting_headers",
        termination_reason: cause === "deadline" ? "drain_timeout" : "downstream_closed",
        upstream_header_wait_ms: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(events())).not.toContain("PRIVATE_VALUE");
  },
);

it("preserves an upstream body failure when the gateway destroys the downstream response", async () => {
  const events = forwardEvents();
  const pending = Promise.withResolvers<ServerResponse>();
  const { start } = await fixture(
    (_req, res) => {
      res.write("partial");
      pending.resolve(res);
    },
    true,
    true,
  );
  const req = start("/download");
  const received = once(req, "response");
  req.end();
  const [response] = (await received) as [IncomingMessage];
  const body = text(response);
  (await pending.promise).destroy();
  await expect(body).rejects.toMatchObject({ code: "ECONNRESET" });
  await vi.waitFor(() =>
    expect(events()).toMatchObject([
      {
        upstream_status: 200,
        upstream_phase: "headers_received",
        termination_reason: "upstream_error",
      },
    ]),
  );
});

const reflect: RequestListener = (req, res) => {
  res.setHeader("Cache-Control", "public, max-age=7");
  res.setHeader("Vary", "Accept");
  res.setHeader("X-Site", "fourth");
  res.end(JSON.stringify([req.url, req.headers.cookie, req.headers.range]));
};

it("matches the fourth-generation listener with OGSD Game absent or explicitly off", async () => {
  const baseline = await fixture(reflect);
  vi.stubEnv("OD_MOUNT_BASE", mount.mountBase);
  vi.stubEnv("OD_SERVICE_PREFIX", mount.servicePrefix);
  vi.stubEnv("OD_SHELL_ASSET_PREFIX", mount.shellAssetPrefix);
  vi.stubEnv("OD_GAME_SERVICE_URL", mount.gameService);
  vi.stubEnv("OD_EXIT_ORIGIN", mount.exitOrigin);
  for (const value of [undefined, "0"]) {
    vi.stubEnv("OD_OGSD_GAME_MOUNT", value);
    vi.stubEnv("OD_GAME_TEST_OVERLAY", value);
    const configuration = readMotionMount();
    expect(configuration).toStrictEqual(mount);
    const current = await fixture(reflect, true, false, cidrs, configuration);
    for (const path of [
      "/",
      "/motion",
      "/motionx",
      "/motion/_shell/__od/registry",
      "/motion/_svc/install.md",
      ...discovery,
      "/auth/me",
      "/cloud-api/games",
      "/motion-api/games",
      "/api/game/games",
      "/api/games",
      "/studios/game",
      "/studios/game/editor/one",
      "/api/game/games/g/play/cover.webp",
      "/api/game/games/g/play/.publication/ebefbc63-f55e-4d9f-95b7-202570c11aef/themes/original.webp",
      "/api/game/games/g/play/~t/fixture.sig/themes/space.webp",
      "/studios//game",
      "/api/x/../game/games",
      "/assets/logo.svg",
    ]) {
      const headers = {
        cookie: "om_session=a; omm_session=b; __Secure-od-motion-id=c",
        accept: "text/html",
        range: "bytes=0-2",
      };
      const before = await baseline.read(path, "GET", headers);
      const after = await current.read(path, "GET", headers);
      delete before.headers.date;
      delete after.headers.date;
      delete before.headers["x-od-request-id"];
      delete after.headers["x-od-request-id"];
      expect(after).toStrictEqual(before);
      expect(after.data.toString()).not.toContain("omm_session");
    }
  }
});

it("keeps the OGSD document boundary at the listener and forwards trusted runtime location", async () => {
  const forwarded = vi.fn<RequestListener>((req, res) => res.end(req.method + " " + req.url));
  using dir = tempDirectory("ogsd-listener-");
  const { shellDir, fingerprint, version } = await laneShell(dir.path);
  const pointer = { ...initial, generation: 1, stable: version, hostFingerprint: [fingerprint] };
  const send = vi.fn<(request: Request) => Promise<Response>>(async () =>
    Response.json({ previewOrigin: laneGame.preview }),
  );
  const { read } = await fixture(forwarded, true, false, cidrs, mount, {
    ...laneOptions,
    shellDir,
    appStore: dir.path,
    appPointers: new Map([["game", async () => pointer]]),
    fetch: send,
  });
  const headers = {
    "x-forwarded-for": "192.0.2.10, 203.0.113.7, 10.0.0.2",
    "cf-connecting-ip": "192.0.2.10",
    "cf-ipcountry": "US",
  };
  const path = "/studios/game/editor/one?existing=true";
  for (const method of ["GET", "POST"]) {
    const reply = await read(path, method, { ...headers, accept: "application/json" });
    expect(reply.data.toString()).toBe(method + " " + path);
  }
  const html = await read(path, "GET", { accept: "text/html" });
  expect(html.status).toBe(200);
  expect(html.data.toString()).toContain(version);
  for (const target of ["/studios//game", "/api/x/../game/games"]) {
    expect((await read(target)).status).toBe(400);
  }
  expect((await read("/api/game/games", "GET", upgradeHeaders)).status).toBe(400);
  expect(forwarded).toHaveBeenCalledTimes(2);
  const runtime = "/api/game/games/runtime-config";
  expect((await read(runtime, "GET", headers)).status).toBe(200);
  const outgoing = send.mock.calls[0]?.[0].headers;
  expect(outgoing?.get("x-real-ip")).toBe("192.0.2.10");
  expect(outgoing?.get("x-forwarded-for")).toBe("192.0.2.10");
  expect(outgoing?.get("cf-ipcountry")).toBe("US");
  expect((await read(runtime, "GET", { "cf-ipcountry": "US" })).status).toBe(200);
  expect(send.mock.calls[1]?.[0].headers.has("cf-ipcountry")).toBe(false);
});

const trustedHeaders = {
  "x-forwarded-for": "198.51.100.9, 192.0.2.10, 203.0.113.7",
  "cf-connecting-ip": "192.0.2.10",
  "x-real-ip": "untrusted",
  "x-forwarded-host": "untrusted",
};

function overlayOptions() {
  for (const [name, value] of Object.entries({
    OD_DEPLOYMENT_ENV: "test",
    OD_GAME_TEST_OVERLAY: "1",
    OD_EXIT_ORIGIN: overlay.origin,
    OD_GAME_SERVICE_URL: overlay.service,
    OD_GAME_FULL_SITE_URL: overlay.service,
    OD_GAME_FULL_SITE_ALB_CIDRS: cidrs,
    OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS: cloudflare,
    OD_GAME_STORAGE_ORIGIN: overlay.storage,
    OD_PRECONNECT_ORIGINS: overlay.motionPreview,
    OD_MOUNT_BASE: mount.mountBase,
    OD_SERVICE_PREFIX: mount.servicePrefix,
    OD_SHELL_ASSET_PREFIX: mount.shellAssetPrefix,
    OD_POINTER_DDB_ENABLED: "1",
    OD_APP_ARCHIVE_PREFIX: "app-releases/test/",
  }))
    vi.stubEnv(name, value);
  const configuration = readMotionMount()!;
  const { trusted } = readGameFullSite(configuration)!;
  return {
    ...laneOptions,
    mount: configuration,
    ogsdTrusted: trusted,
    shellHeaders: readShellHeaders(),
    registry: parseRegistry(
      JSON.stringify({
        ...laneOptions.registry,
        products: [
          { name: "motion", serviceUrl: overlay.motion, features: { diskless: true } },
          { name: "game", serviceUrl: overlay.service },
        ],
        services: { product: "/motion-api", auth: "/auth" },
        gameTestPartition: overlay.partition,
      }),
    ),
    responseHeaderHosts: new Set([new URL(overlay.origin).host]),
  };
}

function transport(cover: boolean, upstream: RequestListener, options?: GatewayOptions) {
  const overrides = cover ? (options ?? overlayOptions()) : undefined;
  return fixture(upstream, true, false, cidrs, mount, overrides);
}

it("requires explicit shared Test settings and rejects mixed services and partitions", () => {
  const options = overlayOptions();
  expect(options.ogsdTrusted.ingress).toBeUndefined();
  expect(() => createGateway(options)).not.toThrow();
  for (const [key, value] of [
    ["OD_GAME_TEST_OVERLAY", undefined],
    ["OD_GAME_TEST_OVERLAY", "0"],
    ["OD_GAME_TEST_OVERLAY", "true"],
    ["OD_OGSD_GAME_MOUNT", "1"],
    ["OD_DEPLOYMENT_ENV", "prod"],
    ["OD_EXIT_ORIGIN", mount.exitOrigin],
    ["OD_GAME_SERVICE_URL", laneGame.service],
    ["OD_GAME_FULL_SITE_URL", undefined],
    ["OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS", cidrs],
    ["OD_POINTER_DDB_ENABLED", "0"],
    ["OD_APP_ARCHIVE_PREFIX", "app-releases/prod/"],
    ["OD_PR_PREVIEW_CONFIG", "/preview/config.json"],
  ] as const) {
    vi.stubEnv(key, value);
    expect(() => readMotionMount()).toThrow(/overlay|OD_GAME_TEST_OVERLAY/iu);
    vi.unstubAllEnvs();
    overlayOptions();
  }
  for (const changed of [
    { mount: laneOptions.mount },
    { registry: { ...options.registry, gameCatalogueOwner: "game" as const } },
    { registry: laneOptions.registry },
    { registry: { ...options.registry, gameTestPartition: "game-mount-1214" } },
    { registry: { ...options.registry, sharedSessionCookies: { motion: "om_session" } } },
    { shellHeaders: { ...options.shellHeaders, gameStorageOrigin: laneGame.storage } },
    { shellHeaders: { ...options.shellHeaders, preconnectOrigins: [laneGame.preview] } },
  ])
    expect(() => createGateway({ ...options, ...changed })).toThrow(/OGSD|shared Test/u);
});

it("accepts only the exact host and direct ALB and Cloudflare chain except local probes", async () => {
  const upstream = vi.fn<RequestListener>(reflectIp);
  const { read } = await transport(true, upstream);
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {
    throw new Error("warning unavailable");
  });
  const { status, headers, data } = await read("/motion", "GET", { "x-forwarded-for": "" });
  expect(warn).toHaveBeenCalledTimes(1);
  expect([status, data.length, headers["x-od-request-id"]]).toEqual([400, 0, undefined]);
  const probe = { host: "127.0.0.1:8787", "x-forwarded-for": "" };
  for (const path of ["/motion/_shell/healthz", "/motion/_shell/readyz"])
    expect((await read(path, "GET", probe)).status).toBe(200);
  for (const path of ["/", "/motion", ...discovery, "/api/game/games", "/studios/game"]) {
    for (const invalid of [
      { host: "apps-test.powerformer.net" },
      { "cf-connecting-ip": "192.0.2.11" },
      { "x-forwarded-for": "192.0.2.10, 203.0.113.7, 10.0.0.2" },
      { "x-forwarded-for": "192.0.2.10, 192.0.2.12" },
      { "x-forwarded-for": "" },
    ])
      expect((await read(path, "GET", invalid)).status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
  expect(JSON.parse((await read("/readyz")).data.toString())).toEqual(["192.0.2.10", "192.0.2.10"]);
  const ipv6 = {
    "x-forwarded-for": "2001:db8::5, 2001:db8:1::2",
    "cf-connecting-ip": "2001:0db8::5",
  };
  expect(JSON.parse((await read("/", "GET", ipv6)).data.toString())).toEqual([
    "2001:db8::5",
    "2001:db8::5",
  ]);
  const other = await fixture(upstream, true, false, alb, mount, overlayOptions());
  expect((await other.read("/")).status).toBe(400);
});

it("keeps the original catalogue session outside fixed Test anonymous routing", async () => {
  const options = overlayOptions();
  const services = new Map(options.registry.products.map((p) => [p.name, p.serviceUrl]));
  expect(gatewayRouteContract(services, false, options).gameCatalogue).toBeUndefined();
  const { read } = await transport(true, reflect, options);
  const path = "/cloud-api/games?tag=a&tag=b";
  const result = await read(path, "GET", { cookie: "om_session=owner; omm_session=peer" });
  expect(JSON.parse(result.data.toString())).toEqual([path, "om_session=owner", null]);
});

it("keeps both shared Test shells, discoveries, cookies and signed origins separate", async () => {
  using dir = tempDirectory("cover-");
  const { shellDir, fingerprint, version } = await laneShell(dir.path);
  const pointer = { ...initial, generation: 1, stable: version, hostFingerprint: [fingerprint] };
  let ticketOrigin = overlay.storage;
  const send = vi.fn<(request: Request) => Promise<Response>>(async (outbound) => {
    if (outbound.url.endsWith("/auth/me"))
      return Response.json({
        authenticated: true,
        authMode: "oidc",
        authMethod: "session_cookie",
        user: { id: "owner", appUserId: "same" },
        activeWorkspaceId: "local",
        workspaces: [{ id: "local", externalWorkspaceId: "shared" }],
      });
    if (outbound.url.endsWith("/auth/callback")) {
      const headers = new Headers();
      headers.append("Set-Cookie", "omm_session=motion; Path=/");
      headers.append("Set-Cookie", "om_session=invalid; Path=/");
      return new Response(null, { headers });
    }
    return Response.json({
      previewOrigin: overlay.preview,
      uploadUrl: ticketOrigin + "/upload",
    });
  });
  const { read } = await transport(
    true,
    (req, res) => {
      res.setHeader("set-cookie", ["omm_session=invalid", "om_session=game"]);
      res.end(req.headers.cookie);
    },
    {
      ...overlayOptions(),
      shellDir,
      appStore: dir.path,
      fetch: send,
      appPointers: new Map([["game", async () => pointer]]),
    },
  );
  const cookie = "om_session=game; omm_session=motion; __Secure-od-motion-id=x";
  const root = await read("/auth/callback", "GET", { cookie });
  expect(root.data.toString()).toBe("om_session=game");
  expect(root.headers["set-cookie"]).toEqual(["om_session=game"]);
  for (const [path, preview, storage] of [
    ["/studios/game", overlay.preview, overlay.storage],
    ["/motion", overlay.motionPreview, overlay.motionStorage],
  ] as const) {
    const page = await read(path, "GET", { accept: "text/html" });
    expect(page.status).toBe(200);
    const csp = page.headers["content-security-policy-report-only"];
    const directives = String(csp).split("; ");
    expect(directives.find((value) => value.startsWith("frame-src "))?.split(" ")).toContain(
      preview,
    );
    expect(directives.find((value) => value.startsWith("connect-src "))?.split(" ")).toEqual(
      expect.arrayContaining(["'self'", storage]),
    );
    expect(csp).not.toMatch(/ogsd|apps-test-preview/u);
    expect(page.data.toString()).not.toContain(laneGame.preview);
  }
  const html = (
    await read("/studios/game/editor/one", "GET", { accept: "text/html" })
  ).data.toString();
  expect(html).toContain(overlay.preview);
  expect(html).toContain('"testOverlay":true');
  expect(html).toContain(version);
  for (const path of discovery) {
    expect((await read(path, "GET", { cookie })).status).toBe(200);
    expect(send.mock.calls.at(-1)?.[0].url).toBe(overlay.motion + path);
    expect(send.mock.calls.at(-1)?.[0].headers.has("cookie")).toBe(false);
  }
  const callback = await read("/motion/_svc/auth/callback", "GET", { cookie });
  expect(callback.headers["set-cookie"]).toEqual([
    "omm_session=motion; Secure; HttpOnly; SameSite=Lax; Path=/motion",
  ]);
  expect(send.mock.calls.at(-1)?.[0].headers.get("cookie")).toBe("omm_session=motion");
  const runtime = "/api/game/games/runtime-config";
  expect((await read(runtime)).status).toBe(200);
  expect(send.mock.calls.at(-1)?.[0].url).toBe(overlay.service + "/cloud-api/games/runtime-config");
  send.mockResolvedValueOnce(Response.json({ previewOrigin: laneGame.preview }));
  expect((await read(runtime)).status).toBe(502);
  const owner = {
    cookie,
    origin: overlay.origin,
    "x-od-game-user": "owner",
    "x-od-game-workspace": "local",
  };
  const tickets = "/api/game/super-agent/uploads/tickets";
  expect((await read(tickets, "POST", owner)).status).toBe(200);
  expect(send.mock.calls.at(-1)?.[0].headers.get("cookie")).toBe("om_session=game");
  ticketOrigin = laneGame.storage;
  expect((await read(tickets, "POST", owner)).status).toBe(502);
  expect((await read(tickets, "POST", { ...owner, origin: mount.exitOrigin })).status).toBe(403);
  expect((await read("/motion/_shell/game/api/game/account/billing", "GET", owner)).status).toBe(
    200,
  );
  for (const [outbound] of send.mock.calls) {
    expect(outbound.headers.get("host")).toBe(new URL(overlay.origin).host);
    expect(outbound.headers.get("x-real-ip")).toBe("192.0.2.10");
    expect(outbound.headers.get("x-forwarded-for")).toBe("192.0.2.10");
  }
});

it("times out stalled mounted requests without sending them to the original site", async () => {
  const upstream = vi.fn<RequestListener>(handler);
  const { read } = await transport(true, upstream, {
    ...overlayOptions(),
    upstreamTimeoutMs: 50,
    fetch: (outbound) =>
      new Promise((_resolve, reject) => {
        outbound.signal.addEventListener("abort", () => reject(outbound.signal.reason), {
          once: true,
        });
      }),
  });
  for (const path of ["/api/game/games/runtime-config", "/motion/_svc/install.md"])
    expect((await read(path)).status).toBe(504);
  expect(upstream).not.toHaveBeenCalled();
});

it("upgrades only original Game paths on the overlay and filters both cookie directions", async () => {
  const events = forwardEvents();
  const { start, read, game } = await transport(true, handler);
  expect((await read("/motion/_svc/mcp", "GET", upgradeHeaders)).status).toBe(400);
  expect((await read("/room", "GET", { ...upgradeHeaders, host: "other.invalid" })).status).toBe(
    400,
  );
  game.on("upgrade", (req, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSet-Cookie: omm_session=bad\r\n\r\n",
    );
    socket.once("data", (data) =>
      socket.end(req.headers.cookie + ":" + req.headers["x-real-ip"] + ":" + data.toString()),
    );
  });
  const req = start("/room", "GET", {
    ...upgradeHeaders,
    cookie: "om_session=game; omm_session=motion",
  });
  const upgraded = once(req, "upgrade");
  req.end();
  const [reply, socket] = (await upgraded) as [IncomingMessage, import("node:net").Socket];
  expect(reply.headers["set-cookie"]).toBeUndefined();
  const id = reply.headers["x-od-request-id"];
  expect(id).toBeTruthy();
  expect(events().at(-1)).toMatchObject({ request_id: id, status: 101 });
  socket.write("ping");
  expect(await text(socket)).toBe("om_session=game:192.0.2.10:ping");
});
