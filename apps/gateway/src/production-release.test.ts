import { Readable } from "node:stream";
import { S3Client, type GetObjectCommand } from "@aws-sdk/client-s3";
import { readAssetArchive } from "./asset-archive.ts";
import { appArtifactArchive } from "./app-artifact-archive.ts";
import { Hono } from "hono";
import { checkedHost } from "../../../scripts/lib/motion-artifact.ts";
import lane from "../../../registry/ogsd-game.json" with { type: "json" };
import { overlayOrigin } from "../../../registry/ogsd-game.ts";
import { GAME_FIXTURE_ORIGIN } from "../../../registry/game-fixture.ts";
import { STAGING_GAME_SERVICE, STAGING_MOTION_SERVICE } from "../../../registry/staging-release.ts";
import { fixedGame } from "./game-mount.ts";
import { motionStartupReader } from "./motion-document.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { production, imageRollout } from "../../../registry/production-release.ts";
import { motionReleaseBase } from "../../../registry/motion-delivery.ts";
import {
  artifact,
  body,
  host,
  payload,
  documentHost,
  writeJson,
} from "../../../scripts/lib/motion-release-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { productionRelease } from "../../../scripts/releases/production-release.ts";
import {
  readAppArchivePrefix,
  readArchiveSettings,
  readPointerSettings,
  readShellHeaders,
} from "./env.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import { productionGameShell, productionOrigin } from "../../../registry/production-site.ts";
import {
  client as forwardedIp,
  productionFixture,
} from "../../../scripts/lib/production-site-fixture.ts";
import { createGateway, type GatewayOptions } from "./app.ts";
import * as pointers from "./pointers/refresh.ts";
import { FilePointerStore } from "./pointers/file.ts";
import { initialPointer, PointerConflict, readState } from "./pointers/model.ts";
import { digest } from "./motion-metadata.ts";
import { productionRegistry, signedRelease } from "./production-release.ts";

const image = "sha256:" + "a".repeat(64);
const settings = {
  OD_PROD_APP_DELIVERY: "1",
  OD_DEPLOYMENT_ENV: "prod",
  OD_RELEASE_DIGEST: image,
  OD_ASSET_ARCHIVE_BUCKET: production.bucket,
  OD_ASSET_ARCHIVE_REGION: production.region,
  OD_APP_ARCHIVE_PREFIX: production.prefix,
  AWS_ROLE_ARN: production.archiveReader,
  AWS_WEB_IDENTITY_TOKEN_FILE: "/projected/token",
  AWS_PROFILE: undefined,
  AWS_DEFAULT_PROFILE: undefined,
  OD_POINTER_DDB_ENABLED: "1",
  OD_POINTER_DDB_TABLE: production.table,
  OD_POINTER_DDB_REGION: production.region,
  OD_POINTER_DDB_READ_ROLE_ARN: production.pointerReader,
};
function configure() {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
it("preserves the existing production shell archive without product delivery", () => {
  configure();
  for (const name of Object.keys(settings))
    if (
      name.startsWith("OD_POINTER") ||
      name.startsWith("OD_APP") ||
      name === "OD_PROD_APP_DELIVERY"
    )
      vi.stubEnv(name, undefined);
  expect(readArchiveSettings()).toMatchObject({
    bucket: production.bucket,
    roleArn: production.archiveReader,
  });
  expect(readPointerSettings()).toBeUndefined();
  expect(readAppArchivePrefix()).toBeUndefined();
});
it("admits only the dedicated production readers", () => {
  configure();
  expect(readAppArchivePrefix()).toBe(production.prefix);
  expect(readPointerSettings()).toEqual({
    region: production.region,
    table: production.table,
    roleArn: production.pointerReader,
    webIdentityTokenFile: settings.AWS_WEB_IDENTITY_TOKEN_FILE,
  });
  expect(readArchiveSettings()).toMatchObject({
    bucket: production.bucket,
    roleArn: production.archiveReader,
  });
});
it.each([
  ["OD_PROD_APP_DELIVERY", undefined],
  ["OD_DEPLOYMENT_ENV", "test"],
  ["OD_DEPLOYMENT_ENV", "staging"],
  ["OD_APP_ARCHIVE_PREFIX", "app-releases/test/"],
  ["OD_ASSET_ARCHIVE_BUCKET", production.bucket.replace("prod", "test")],
  ["OD_ASSET_ARCHIVE_REGION", "us-west-2"],
  ["OD_POINTER_DDB_REGION", "us-east-1 "],
  ["OD_POINTER_DDB_TABLE", "refly-test-od-release-pointers"],
  ["OD_POINTER_DDB_READ_ROLE_ARN", production.archiveReader],
  ["AWS_ROLE_ARN", production.pointerReader],
  ["AWS_PROFILE", "test"],
  ["AWS_WEB_IDENTITY_TOKEN_FILE", undefined],
  ["OD_APP_STORE", "/local"],
  ["OD_MOTION_STORE", "/local"],
  ["OD_POINTER_DDB_ENABLED", "0"],
  ["OD_RELEASE_DIGEST", undefined],
  ["OD_GAME_SIGNING_KID", "pilot"],
  ["OD_TRAFFIC_DRILL_ENABLED", "1"],
  ["OD_OGSD_GAME_MOUNT", "1"],
] as const)("rejects invalid production %s", (name, value) => {
  configure();
  vi.stubEnv(name, value);
  expect(readPointerSettings).toThrow(/production|signing/i);
  expect(readAppArchivePrefix).toThrow(/production|signing/i);
  expect(readArchiveSettings).toThrow(/production|signing/i);
});
const registry = {
  motionDelivery: "import-map" as const,
  appDelivery: ["game"],
  products: ["motion", "game"].map((name) => ({ name, serviceUrl: "http://" + name + ".example" })),
};
it.each([
  { gameTestPartition: "game-mount-1214" },
  { appDelivery: ["design"] },
  { links: { gameTestFixture: "/game/app" } },
  { appDelivery: ["game-mount-test"] },
])("rejects non-production registry %j", (overrides) => {
  expect(() => productionRegistry({ ...registry, ...overrides })).toThrow(
    "production product registry",
  );
});
const keys = new Map(["game", "motion"].map((app) => [app, generateKeyPairSync("ed25519")]));
async function key(app: string) {
  return keys.get(app)!.publicKey.export({ format: "pem", type: "spki" }).toString();
}
async function build(
  root: string,
  app: string,
  hostFingerprint: string,
  source = body.source,
  title = body.manifest.title,
) {
  const metadata = {
    ...body,
    source,
    manifest: { ...body.manifest, name: app, title },
    environment: "prod",
    hostFingerprint,
  };
  const { version, artifactDir } = await artifact(root, metadata);
  const release = { ...metadata, version };
  const signature = sign(
    null,
    Buffer.from("od-platform:prod:" + app + ":" + version),
    keys.get(app)!.privateKey,
  ).toString("base64");
  const envelope = { release, signature };
  await writeJson(join(artifactDir, "release.json"), envelope);
  return { version, artifactDir, envelope };
}
it("rejects cross-product signing keys, non-production graphs and tampering", async () => {
  using temp = tempDirectory("od-sign-");
  const { envelope } = await build(temp.path, "game", digest("host"));
  await expect(signedRelease(envelope, "game", () => key("motion"))).rejects.toThrow("signature");
  for (const environment of ["test", "staging", undefined]) {
    await expect(
      signedRelease({ ...envelope, release: { ...envelope.release, environment } }, "game", key),
    ).rejects.toThrow("production metadata");
  }
  await expect(
    signedRelease(
      { ...envelope, release: { ...envelope.release, hostFingerprint: digest("other") } },
      "game",
      key,
    ),
  ).rejects.toThrow("metadata");
});

async function deliveryFixture(root: string, bad?: string) {
  const fingerprint = await documentHost(root);
  const objects = new Map<string, string>();
  async function reader(app: string) {
    const { version, envelope } = await build(root, app, fingerprint);
    const base = "/" + production.prefix + app + "/" + version + "/";
    objects.set(
      base + "release.json",
      JSON.stringify(
        app === bad ? { ...envelope, signature: Buffer.alloc(64).toString("base64") } : envelope,
      ),
    );
    const pointer = {
      ...initialPointer({ environment: "prod", app }),
      generation: 2,
      approval: "approved",
      stable: digest("previous"),
      emergencyFallback: digest("previous"),
      candidate: version,
      rolloutId: imageRollout(image),
      hostFingerprint: [fingerprint],
      weight: 100,
    };
    return { version, pointer, read: async () => pointer };
  }
  const motion = await reader("motion");
  const game = await reader("game");
  const options: GatewayOptions = {
    registry,
    deployment: "prod",
    releaseId: image,
    shellDir: root,
    productionKeys: key,
    motionPointer: motion.read,
    appPointers: new Map([["game", game.read]]),
    appArchive: async (_, path) => {
      const text = objects.get(path);
      return text
        ? new Response(text, {
            headers: {
              "Content-Length": String(Buffer.byteLength(text)),
              "x-amz-checksum-sha256": Buffer.from(digest(text), "hex").toString("base64"),
            },
          })
        : new Response(null, { status: 404 });
    },
  };
  const mounted = {
    ...options,
    registry: {
      ...registry,
      products: [
        { name: "motion", serviceUrl: services.motion },
        { name: "game", serviceUrl: services.service },
      ],
    },
  };
  return { options, mounted, motion, game, fingerprint, objects };
}

function identity(appUserId = "same", externalWorkspaceId = "shared") {
  return Response.json({
    authenticated: true,
    authMode: "oidc",
    authMethod: "session_cookie",
    user: { id: "owner", appUserId },
    activeWorkspaceId: "local",
    workspaces: [{ id: "local", externalWorkspaceId }],
  });
}

const allRoutes = { forward: true, motion: true, game: true };
const signedIn = {
  cookie: "om_session=game; omm_session=motion",
  origin: productionOrigin,
  "x-od-game-user": "owner",
  "x-od-game-workspace": "local",
};

it("serves only probes when production delivery is staged with all routes off and an empty chain", async () => {
  configure();
  expect(readAppArchivePrefix()).toBe(production.prefix);
  using temp = tempDirectory("od-probes-");
  const { mounted } = await deliveryFixture(temp.path);
  const upstream = vi.fn<import("node:http").RequestListener>((_, res) => res.end("upstream"));
  const archive = vi.fn<NonNullable<GatewayOptions["appArchive"]>>(mounted.appArchive!);
  using fixture = await productionFixture(
    { forward: false, motion: false, game: false },
    { ...mounted, appArchive: archive },
    upstream,
    "",
  );
  for (const path of ["/healthz", "/readyz"])
    expect((await fixture.read(path)).body).toBe('{"ok":true}');
  for (const path of [
    "/",
    "/motion",
    "/studios/game",
    "/api/game/games",
    "/__od/registry",
    "/auth/callback",
  ])
    expect((await fixture.read(path)).status).toBe(404);
  expect(archive).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
  fixture.drain();
  expect((await fixture.read("/readyz")).status).toBe(503);
});

it("rejects the rehearsal host while serving both signed production mounts", async () => {
  using temp = tempDirectory("od-production-host-");
  const { mounted, motion, game } = await deliveryFixture(temp.path);
  using gateway = await productionFixture(allRoutes, mounted);
  for (const [path, version] of [
    ["/motion", motion.version],
    ["/studios/game", game.version],
  ] as const) {
    const page = await gateway.read(path);
    expect(page.status).toBe(200);
    expect(page.body).toContain(version);
  }
  const rehearsalHost = { host: new URL(overlayOrigin).host };
  for (const path of ["/", "/motion", "/studios/game", "/api/game/games"]) {
    expect((await gateway.read(path, rehearsalHost)).status).toBe(400);
    expect(
      (await gateway.read(path, { ...rehearsalHost, connection: "Upgrade", upgrade: "websocket" }))
        .status,
    ).toBe(400);
  }
});

it("disables paired routes when Motion cannot start and keeps signed Game available", async () => {
  using temp = tempDirectory("od-start-");
  const { mounted, game } = await deliveryFixture(temp.path);
  delete mounted.motionPointer;
  using fixture = await productionFixture(allRoutes, mounted);
  expect((await fixture.read("/motion")).status).toBe(503);
  for (const path of ["/motion/_shell/game", "/motion/_shell/game/api/game/account/billing"])
    expect((await fixture.read(path, signedIn)).status).toBe(404);
  const page = await fixture.read("/studios/game");
  expect(page.status).toBe(200);
  expect(page.body).toContain(game.version);
  expect(page.body).toContain('"pairedGame":false');
});

it.each([false, true])(
  "relays read-only Game play images and assets with Motion enabled %s",
  async (motion) => {
    using temp = tempDirectory("od-play-");
    const { mounted } = await deliveryFixture(temp.path);
    const send = vi.fn<(req: Request) => Promise<Response>>(
      async () => new Response("image", { headers: { "content-type": "image/webp" } }),
    );
    using fixture = await productionFixture({ ...allRoutes, motion }, { ...mounted, fetch: send });
    const path = "/games/g/play/~t/fixture.sig/themes/space.webp";
    const response = await fixture.read("/api/game" + path);
    expect(response.status).toBe(200);
    expect(response.body).toBe("image");
    expect(response.headers["content-type"]).toBe("image/webp");
    expect(send.mock.lastCall?.[0].url).toBe(services.service + "/cloud-api" + path);
    expect((await fixture.read("/api/game" + path, signedIn, "POST")).status).toBe(404);
    const pinned =
      "/games/g/play/.publication/ebefbc63-f55e-4d9f-95b7-202570c11aef/assets/fox.webp";
    for (const method of ["GET", "HEAD"]) {
      const result = await fixture.read("/api/game" + pinned, {}, method);
      expect(result.status).toBe(200);
      expect(result.body).toBe(method === "HEAD" ? "" : "image");
      expect(send.mock.lastCall?.[0].url).toBe(services.service + "/cloud-api" + pinned);
      expect(send.mock.lastCall?.[0].method).toBe(method);
    }
    expect((await fixture.read("/api/game" + pinned, signedIn, "POST")).status).toBe(404);
    expect(send).toHaveBeenCalledTimes(3);
    send.mockResolvedValueOnce(identity());
    const file = "/assets/" + randomUUID() + "/versions/" + randomUUID() + "/file";
    const asset = await fixture.read("/api/game" + file, signedIn);
    expect(asset.status).toBe(200);
    expect(asset.body).toBe("image");
    expect(send.mock.lastCall?.[0].url).toBe(services.service + "/motion-api" + file);
    expect(send.mock.lastCall?.[0].headers.get("cookie")).toBe("om_session=game");
  },
);

const gameBilling = "/api/game/account/billing";
const pairedBilling = "/motion/_shell/game" + gameBilling;
const gameOnly = { ...signedIn, cookie: "om_session=game" };

it.each([false, true])(
  "pins standalone Game billing when Motion is disabled or fails startup (enabled %s)",
  async (motion) => {
    using temp = tempDirectory("od-game-billing-");
    const { mounted } = await deliveryFixture(temp.path);
    if (motion) delete mounted.motionPointer;
    const send = vi.fn<(req: Request) => Promise<Response>>(async (req) => {
      if (req.url === services.service + "/auth/me") return identity();
      return Response.json({ billing: { plan: "team" } });
    });
    using fixture = await productionFixture({ ...allRoutes, motion }, { ...mounted, fetch: send });
    const read = await fixture.read(gameBilling, gameOnly);
    expect(read.status).toBe(200);
    expect(JSON.parse(read.body)).toEqual({ billing: { plan: "team" } });
    expect(read.headers["cache-control"]).toBe("private, no-store");
    expect(send.mock.calls.map(([req]) => [req.url, req.headers.get("cookie")])).toEqual([
      [services.service + "/auth/me", gameOnly.cookie],
      [services.service + "/motion-api/account/summary", gameOnly.cookie],
    ]);
    send.mockClear();
    for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE"])
      expect((await fixture.read(gameBilling, gameOnly, method)).status).toBe(404);
    for (const product of ["motion", "design"])
      expect(
        (await fixture.read("/api/game/web-publish/" + product + "/a", gameOnly, "POST")).status,
      ).toBe(404);
    expect(
      (await fixture.read(gameBilling, { ...signedIn, cookie: "omm_session=motion" })).status,
    ).toBe(401);
    expect(send).not.toHaveBeenCalled();
    expect((await fixture.read(gameBilling, { cookie: gameOnly.cookie })).status).toBe(403);
    for (const header of ["x-od-game-user", "x-od-game-workspace"])
      expect((await fixture.read(gameBilling, { ...gameOnly, [header]: "stale" })).status).toBe(
        403,
      );
    send.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await fixture.read(gameBilling, gameOnly)).status).toBe(401);
    expect(send.mock.calls.map(([req]) => req.url)).toEqual(
      Array(4).fill(services.service + "/auth/me"),
    );
  },
);

it("rejects invalid Motion sessions on paired production billing without a standalone fallback", async () => {
  using temp = tempDirectory("od-paired-billing-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(req: Request) => Promise<Response>>();
  using fixture = await productionFixture(allRoutes, { ...mounted, fetch: send });
  expect((await fixture.read(gameBilling, gameOnly)).status).toBe(404);
  const empty = { ...signedIn, cookie: gameOnly.cookie + "; omm_session=" };
  expect((await fixture.read(pairedBilling, empty)).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
  for (const [peer, status, code] of [
    [new Response(null, { status: 401 }), 401, "UNAUTHORIZED"],
    [identity("other"), 403, "account_mismatch"],
    [identity("same", "other"), 403, "workspace_mismatch"],
  ] as const) {
    send.mockClear();
    send.mockResolvedValueOnce(identity()).mockResolvedValueOnce(peer);
    const result = await fixture.read(pairedBilling, signedIn);
    expect(result.status).toBe(status);
    expect(JSON.parse(result.body)).toMatchObject({ code });
    expect(send.mock.calls.map(([req]) => req.url)).toEqual([
      services.service + "/auth/me",
      services.motion + "/auth/me",
    ]);
  }
});

it("uses the same trusted forwarding headers on both paths and preserves anonymous asset caching", async () => {
  using temp = tempDirectory("od-headers-");
  const { mounted } = await deliveryFixture(temp.path);
  const immutable = "public, max-age=31536000, immutable";
  const send = vi.fn<(req: Request) => Promise<Response>>(async (req) => {
    if (req.url.endsWith("/auth/me")) return identity();
    return new Response("body", {
      headers: {
        "Cache-Control": immutable,
        ...(req.url.endsWith("session.js") && { "set-cookie": "omm_session=bad" }),
      },
    });
  });
  using fixture = await productionFixture(allRoutes, { ...mounted, fetch: send }, (req, res) =>
    res.end(JSON.stringify(req.headers)),
  );
  const forged = Object.fromEntries(
    [
      "x-original-forwarded-for",
      "x-cluster-client-ip",
      "x-proxyuser-ip",
      "x-original-host",
      "x-host",
      "x-original-url",
      "x-rewrite-url",
      "forwarded",
      "true-client-ip",
      "x-client-ip",
      "x-forwarded-host",
      "x-real-ip",
    ].map((name) => [name, "forged"]),
  );
  const headers = { ...signedIn, ...forged, authorization: "ignored" };
  const asset = "/motion/_svc/editor-assets/chunk-123.js";
  for (const method of ["GET", "HEAD"])
    expect((await fixture.read(asset, headers, method)).headers["cache-control"]).toBe(immutable);
  const outgoing = Object.fromEntries(send.mock.calls[0]![0].headers);
  expect(outgoing.cookie).toBeUndefined();
  expect(outgoing.authorization).toBeUndefined();
  for (const actual of [outgoing, JSON.parse((await fixture.read("/", headers)).body)]) {
    expect(Object.values(actual)).not.toContain("forged");
    expect(actual).toMatchObject({
      host: new URL(productionOrigin).host,
      "x-forwarded-host": new URL(productionOrigin).host,
      "x-forwarded-proto": "https",
      "x-real-ip": forwardedIp,
      "x-forwarded-for": forwardedIp,
    });
  }
  for (const path of ["editor-assets/session.js", "motion-api/projects", "mcp", "auth/login"]) {
    const reply = await fixture.read("/motion/_svc/" + path, headers);
    expect(reply.status).toBe(200);
    expect(reply.headers["cache-control"]).toBe("private, no-store");
  }
});

it.each([
  ["https://files.example", "https://files.example/bucket/demo?signature=fixture", 200],
  ["https://files.example", "https://files.example.other/bucket/demo", 502],
  ["https://files.example", "https://files.example:8443/bucket/demo", 502],
  ["https://files.example", "http://files.example/bucket/demo", 502],
  [undefined, "https://files.example/bucket/demo", 502],
] as const)(
  "checks production ticket storage %s against %s",
  async (storage, uploadUrl, expected) => {
    vi.stubEnv("OD_GAME_STORAGE_ORIGIN", storage);
    using temp = tempDirectory("od-storage-");
    const { mounted } = await deliveryFixture(temp.path);
    using fixture = await productionFixture(allRoutes, {
      ...mounted,
      shellHeaders: readShellHeaders(),
      fetch: async (req) =>
        req.url.endsWith("/auth/me") ? identity() : Response.json({ uploadUrl }),
    });
    const result = await fixture.read("/api/game/super-agent/uploads/tickets", signedIn, "POST");
    expect(result.status).toBe(expected);
    expect(JSON.parse(result.body).uploadUrl).toBe(expected === 200 ? uploadUrl : undefined);
  },
);

const gameDocument = { headers: { Accept: "text/html" } };

async function gameReplacement(root: string, { kill = false, stallMotion = false } = {}) {
  const { options, game, objects, fingerprint, motion } = await deliveryFixture(root);
  const next = await build(root, GAME_PRODUCT, fingerprint, "c".repeat(40));
  objects.set(
    "/" + production.prefix + GAME_PRODUCT + "/" + next.version + "/release.json",
    JSON.stringify(next.envelope),
  );
  const gate = Promise.withResolvers<string>();
  const read = vi.fn<typeof game.read>(game.read);
  const verify = vi.fn<typeof key>(key);
  const readers = vi.spyOn(pointers, "refreshingPointer");
  if (stallMotion)
    options.motionPointer = vi
      .fn<typeof motion.read>()
      .mockResolvedValueOnce(motion.pointer)
      .mockReturnValue(new Promise(() => {}));
  const app = createGateway({
    ...options,
    appPointers: new Map([[GAME_PRODUCT, read]]),
    productionKeys: (name) => (name === GAME_PRODUCT ? verify(name) : key(name)),
  });
  const page = async () => app.request("/studios/game", gameDocument);
  game.pointer.generation = 1;
  motion.pointer.generation = 1;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  onTestFinished(async () => {
    gate.resolve(await key(GAME_PRODUCT));
    vi.useRealTimers();
  });
  const first = await page();
  expect(first.status).toBe(200);
  expect(await first.text()).toContain('"generation":1');
  game.pointer.generation++;
  if (kill) {
    game.pointer.kill = true;
    game.pointer.stable = game.pointer.emergencyFallback = next.version;
  } else game.pointer.candidate = next.version;
  verify.mockReturnValueOnce(gate.promise);
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
  const index = readers.mock.calls.findIndex(([source]) => source === read);
  const snapshot: ReturnType<typeof pointers.refreshingPointer> =
    readers.mock.results[index]!.value;
  const peek = vi.spyOn(snapshot, "peek");
  return { game, motion, next, read, verify, gate, peek, page, app };
}

it.each(["valid", "invalid", "timeout", "kill", "invalid kill"])(
  "handles concurrent Game documents during %s replacement validation",
  async (mode) => {
    using temp = tempDirectory("od-game-generation-");
    const { game, motion, next, read, verify, gate, peek, page, app } = await gameReplacement(
      temp.path,
      { kill: mode.includes("kill") },
    );
    let finished = 0;
    const requests = Promise.all(Array.from({ length: 3 }, () => page().finally(() => finished++)));
    await vi.waitFor(() => expect(peek).toHaveBeenCalledTimes(3));
    const sibling = await app.request("/motion/explore");
    expect(sibling.status).toBe(200);
    expect(await sibling.text()).toContain(motion.version);
    for (const path of ["/healthz", "/readyz"]) expect((await app.request(path)).status).toBe(200);
    const early = finished;
    if (mode === "timeout") await vi.advanceTimersByTimeAsync(2_000);
    else gate.resolve(await key(mode.startsWith("invalid") ? "motion" : GAME_PRODUCT));
    const success = mode === "valid" || mode === "kill";
    for (const response of await requests) {
      expect(response.status).toBe(success ? 200 : 503);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      const html = await response.text();
      expect(html).not.toContain(game.version);
      expect(html.includes(next.version)).toBe(success);
      expect(html.includes('"generation":2')).toBe(success);
    }
    expect(early).toBe(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledTimes(2);
    if (mode === "timeout") {
      await vi.advanceTimersByTimeAsync(2_000);
      gate.resolve(await key(GAME_PRODUCT));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect((await page()).status).toBe(success ? 200 : 503);
  },
);

it("keeps the shared Game refresh alive after a document times out", async () => {
  using temp = tempDirectory("od-game-slow-");
  const { page, peek, gate, next, read, verify } = await gameReplacement(temp.path);
  const waiting = page();
  await vi.waitFor(() => expect(peek).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await waiting).status).toBe(503);
  await vi.advanceTimersByTimeAsync(5_000 - performance.now());
  gate.resolve(await key(GAME_PRODUCT));
  await vi.waitFor(() => expect(peek()).toMatchObject({ status: "ready" }));
  const later = await page();
  expect(later.status).toBe(200);
  const html = await later.text();
  expect(html).toContain(next.version);
  expect(html).toContain('"generation":2');
  expect(read).toHaveBeenCalledTimes(2);
  expect(verify).toHaveBeenCalledTimes(2);
});

it("omits Motion if its lease expires while a Game document waits", async () => {
  using temp = tempDirectory("od-motion-expiry-");
  const { page, peek, gate, next, motion, app } = await gameReplacement(temp.path, {
    stallMotion: true,
  });
  await vi.advanceTimersByTimeAsync(3_500 - performance.now());
  const waiting = page();
  await vi.waitFor(() => expect(peek).toHaveBeenCalledOnce());
  expect(await (await app.request("/motion/explore")).text()).toContain(motion.version);
  await vi.advanceTimersByTimeAsync(5_000 - performance.now());
  gate.resolve(await key(GAME_PRODUCT));
  const response = await waiting;
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain(next.version);
  expect(html).not.toContain(motion.version);
  expect(html).toContain('id="od-motion-release">null</script>');
});

it("finishes the observed Game generation before reading a newer upstream kill", async () => {
  using temp = tempDirectory("od-game-next-");
  const { page, peek, gate, game, next, read } = await gameReplacement(temp.path);
  const waiting = page();
  await vi.waitFor(() => expect(peek).toHaveBeenCalledOnce());
  Object.assign(game.pointer, {
    generation: 3,
    kill: true,
    stable: game.version,
    emergencyFallback: game.version,
  });
  gate.resolve(await key(GAME_PRODUCT));
  const second = await waiting;
  expect(second.status).toBe(200);
  const secondHtml = await second.text();
  expect(secondHtml).toContain(next.version);
  expect(secondHtml).toContain('"generation":2');
  expect(read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2_000);
  const third = await page();
  expect(third.status).toBe(200);
  const thirdHtml = await third.text();
  expect(thirdHtml).toContain('"generation":3');
  expect(thirdHtml).toContain(game.version);
  expect(thirdHtml).not.toContain(next.version);
  expect(read).toHaveBeenCalledTimes(3);
});

it("rejects a Game replacement without approval before loading its graph", async () => {
  using temp = tempDirectory("od-game-approval-");
  const { options, game } = await deliveryFixture(temp.path);
  const appArchive = vi.fn<NonNullable<GatewayOptions["appArchive"]>>(options.appArchive!);
  const productionKeys = vi.fn<typeof key>(key);
  const app = createGateway({ ...options, appArchive, productionKeys });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    expect((await app.request("/studios/game", gameDocument)).status).toBe(200);
    game.pointer.generation++;
    expect(appArchive).toHaveBeenCalledTimes(2);
    expect(productionKeys).toHaveBeenCalledTimes(2);
    appArchive.mockClear();
    productionKeys.mockClear();
    game.pointer.candidate = digest("uncached replacement");
    game.pointer.approval = "";
    await vi.advanceTimersByTimeAsync(2_000);
    const revoked = await app.request("/studios/game", gameDocument);
    expect(revoked.status).toBe(503);
    expect(await revoked.text()).not.toContain(game.version);
    expect(appArchive).not.toHaveBeenCalled();
    expect(productionKeys).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["motion", "game"])(
  "isolates a bad %s graph while serving the other current release",
  async (bad) => {
    using temp = tempDirectory("od-prod-");
    const { options, mounted, motion, game, fingerprint, objects } = await deliveryFixture(
      temp.path,
      bad,
    );
    const gateway = () => createGateway(options);
    const app = gateway();
    const healthy = bad === GAME_PRODUCT ? motion : game;
    const path = healthy === motion ? "/motion/explore" : "/game/app/";
    const response = await app.request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-od-release")).toBe(image);
    expect(await response.text()).toContain(healthy.version);
    expect(
      (await app.request(bad === GAME_PRODUCT ? "/game/app/" : "/motion/explore")).status,
    ).toBe(503);
    objects.set(
      "/" + production.prefix + healthy.pointer.app + "/" + healthy.version + "/files/App.js",
      "corrupt",
    );
    expect(
      (await app.request(motionReleaseBase(healthy.version, healthy.pointer.app) + "App.js"))
        .status,
    ).toBe(503);
    objects.set(
      "/" + production.prefix + healthy.pointer.app + "/" + healthy.version + "/files/App.js",
      payload,
    );
    expect(
      await (
        await app.request(motionReleaseBase(healthy.version, healthy.pointer.app) + "App.js")
      ).text(),
    ).toBe(payload);
    const gamePreview = "https://preview.open-design.app";
    const send = vi.fn<(req: Request) => Promise<Response>>(async (req) => {
      if (req.url.endsWith("/auth/me")) return identity();
      if (req.url === services.service + "/auth/logout") return Response.json({ ok: true });
      if (req.url.endsWith("/auth/login?returnTo=%2Fmotion"))
        return new Response(null, {
          status: 302,
          headers: [
            ["location", "/auth/callback"],
            ["set-cookie", "omm_oidc_tx=good"],
            ["set-cookie", "om_session=bad"],
          ],
        });
      return Response.json({ previewOrigin: gamePreview });
    });
    for (const dual of [false, true]) {
      using fixture = await productionFixture(
        { forward: true, motion: dual || healthy === motion, game: dual || healthy === game },
        { ...mounted, fetch: send },
      );
      const gamePath = "/studios/game/editor/abc";
      const page = await fixture.read(healthy === motion ? path : gamePath);
      const prefix = healthy === motion ? "/motion/_shell" : productionGameShell;
      expect(page.status).toBe(200);
      expect(page.headers.vary?.includes("Accept") ?? false).toBe(healthy === game);
      expect(page.body.includes('"pairedGame":true')).toBe(dual && healthy === game);
      expect(page.body.includes(gamePreview)).toBe(healthy === game);
      expect(page.body).toContain(prefix + motionReleaseBase(healthy.version, healthy.pointer.app));
      expect(page.body).not.toContain(bad === GAME_PRODUCT ? game.version : motion.version);
      expect(
        (
          await fixture.read(
            prefix + motionReleaseBase(healthy.version, healthy.pointer.app) + "App.js",
          )
        ).body,
      ).toBe(payload);
      expect((await fixture.read(healthy === motion ? gamePath : "/motion")).status).toBe(
        dual ? 503 : 200,
      );
      expect((await fixture.read("/auth/callback")).body).toBe("/auth/callback");
      expect((await fixture.read("/readyz")).status).toBe(200);
    }
    using fixture = await productionFixture(
      { forward: true, motion: true, game: true },
      { ...mounted, fetch: send },
    );
    const cookie = "om_session=game; omm_session=motion";
    const login = await fixture.read("/motion/_svc/auth/login", { cookie });
    expect(login.headers.location).toBe("/motion/_svc/auth/callback");
    expect(login.headers["set-cookie"]).toEqual([
      "omm_oidc_tx=good; Secure; HttpOnly; SameSite=Lax; Path=/motion",
    ]);
    expect(send.mock.calls.at(-1)?.[0].headers.get("cookie")).toBe("omm_session=motion");
    expect((await fixture.read("/api/game/games/runtime-config")).status).toBe(200);
    const runtime = send.mock.calls.at(-1)?.[0];
    expect(runtime?.url).toBe(services.service + "/cloud-api/games/runtime-config");
    expect(runtime?.headers.get("cookie")).toBeNull();
    expect(runtime?.headers.get("host")).toBe(new URL(productionOrigin).host);
    expect(runtime?.headers.get("x-forwarded-for")).toBe(forwardedIp);
    for (const previewOrigin of [productionOrigin, "https://preview.open-design.ai"]) {
      send.mockResolvedValueOnce(Response.json({ previewOrigin }));
      expect((await fixture.read("/api/game/games/runtime-config")).status).toBe(502);
    }
    expect((await fixture.read("/api/game/account/summary", { cookie })).status).toBe(200);
    expect(send.mock.calls.at(-1)?.[0].headers.get("cookie")).toBe("om_session=game");
    expect((await fixture.read("/api/game/games", {}, "PATCH")).status).toBe(404);
    expect((await fixture.read("/api/game/not-listed")).status).toBe(404);
    expect((await fixture.read("/api/games")).body).toBe("/api/games");
    const origin = productionOrigin;
    send.mockClear();
    expect((await fixture.read(pairedBilling, gameOnly)).status).toBe(200);
    expect(send.mock.calls.map(([req]) => [req.url, req.headers.get("cookie")])).toEqual([
      [services.service + "/auth/me", "om_session=game"],
      [services.service + "/motion-api/account/summary", "om_session=game"],
    ]);
    expect((await fixture.read(pairedBilling, signedIn)).status).toBe(200);
    expect(send.mock.calls.at(-2)?.[0].headers.get("cookie")).toBe("omm_session=motion");
    expect(send.mock.calls.at(-1)?.[0].headers.get("cookie")).toBe("om_session=game");
    send.mockClear();
    expect((await fixture.read("/motion/_shell/logout", { cookie, origin }, "POST")).status).toBe(
      503,
    );
    expect(send.mock.calls.map(([request]) => request.url)).toEqual([
      services.service + "/auth/logout",
      services.motion + "/auth/logout",
    ]);
    const fallback = await build(temp.path, healthy.pointer.app, fingerprint, "c".repeat(40));
    objects.set(
      "/" + production.prefix + healthy.pointer.app + "/" + fallback.version + "/release.json",
      JSON.stringify(fallback.envelope),
    );
    const current = { ...healthy.pointer };
    Object.assign(healthy.pointer, {
      kill: true,
      stable: fallback.version,
      emergencyFallback: fallback.version,
    });
    const killed = await gateway().request(path);
    expect(killed.status).toBe(200);
    const html = await killed.text();
    expect(html).toContain(fallback.version);
    expect(html).not.toContain(healthy.version);
    for (const invalid of [
      { environment: "test" },
      { app: "game-mount-test" },
      { stable: "b4" },
      { rolloutId: imageRollout("sha256:" + digest("other")) },
      { hostFingerprint: [digest("other")] },
    ]) {
      Object.assign(healthy.pointer, current, invalid);
      expect((await gateway().request(path)).status).toBe(503);
    }
  },
);

it.each(["game", "motion"])(
  "archives and activates %s with independent CAS and read-only status",
  async (app) => {
    using temp = tempDirectory("od-cli-");
    const shell = join(temp.path, "shell");
    const fingerprint = await documentHost(shell);
    const previous = await build(temp.path, app, fingerprint);
    const next = await build(temp.path, app, fingerprint, "b".repeat(40));
    const config = join(temp.path, "registry.json");
    await writeJson(config, registry);
    const store = new FilePointerStore(join(temp.path, "store"), { environment: "prod", app });
    const objects = new Map<string, string>();
    const io = {
      key,
      authorize: vi.fn<(role: string) => Promise<void>>(async (_role: string) => {}),
      store: vi.fn<() => FilePointerStore>(() => store),
      object: vi.fn<(path: string, file: string, hash: string, write?: boolean) => Promise<void>>(
        async (path: string, file: string, hash: string, write = true) => {
          if (write) {
            if (digest(await readFile(file)) !== hash) throw new Error("checksum");
            objects.set(path, hash);
          }
          if (objects.get(path) !== hash) throw new Error("missing archive");
        },
      ),
    };
    const scope = ["--environment", "prod", "--app", app];
    const run = (...args: string[]) => productionRelease([...scope, ...args], io);
    const archive = ["archive", "--approval", "review", "--artifact"];
    const activation = (stable: string, candidate: string, generation: number, release = image) => [
      "activate",
      "--host",
      shell,
      "--registry",
      config,
      "--previous",
      stable,
      "--candidate",
      candidate,
      "--x-od-release",
      release,
      "--approval",
      "review",
      "--actor",
      "owner",
      "--reason",
      "launch",
      "--expect-generation",
      String(generation),
    ];
    const args = activation(previous.artifactDir, next.artifactDir, 0);
    const activate = ["--weight", "0", ...args];
    await expect(run(...activate)).rejects.toThrow("dry-run");
    await expect(run(...archive, next.artifactDir)).rejects.toThrow("dry-run");
    await expect(run(...activate, "--write-production", "--dry-run")).rejects.toThrow("dry-run");
    await expect(run("status", "--write-production")).rejects.toThrow("read-only");
    await run(...activate, "--dry-run");
    await run(...archive, next.artifactDir, "--dry-run");
    expect(io.authorize).not.toHaveBeenCalled();
    expect(io.store).not.toHaveBeenCalled();
    expect(io.object).not.toHaveBeenCalled();
    await expect(run(...activate, "--write-production")).rejects.toThrow("missing archive");
    for (const { artifactDir } of [previous, next])
      await run(...archive, artifactDir, "--write-production");
    expect([...objects.keys()].every((k) => k.startsWith(production.prefix + app + "/"))).toBe(
      true,
    );
    expect(io.authorize).toHaveBeenCalledWith("refly-prod-od-" + app + "-artifact-publisher");
    const before = new Map(objects);
    await run(...activate, "--write-production");
    expect(await run("status")).toMatchObject({
      generation: 1,
      app,
      stable: previous.version,
      emergencyFallback: previous.version,
      candidate: next.version,
      hostFingerprint: [fingerprint],
      "x-od-release": image,
    });
    await expect(run(...activate, "--write-production")).rejects.toThrow(PointerConflict);
    expect(io.authorize).toHaveBeenCalledWith(production.table + "-status");
    expect(io.authorize).toHaveBeenCalledWith("refly-prod-od-" + app + "-pointer-publisher");
    expect(objects).toEqual(before);
    const second = activate.with(activate.length - 1, "1");
    await expect(run(...second, "--write-production")).rejects.toThrow("Use step");
    await expect(
      run(
        ...activation(next.artifactDir, previous.artifactDir, 1),
        "--weight",
        "0",
        "--write-production",
      ),
    ).rejects.toThrow("Previous graph");
    const other = await build(temp.path, app, digest("wrong host"));
    await expect(
      run(
        ...second.map((arg) => (arg === next.artifactDir ? other.artifactDir : arg)),
        "--dry-run",
      ),
    ).rejects.toThrow("host mismatch");
    expect((await store.read()).audit).toHaveLength(1);
    const step = (weight: string, generation: number) => [
      "step",
      "--weight",
      weight,
      ...args.slice(1, -1),
      String(generation),
    ];
    const snapshot = join(temp.path, "status.json");
    await writeJson(snapshot, await run("status"));
    await expect(run(...args, "--dry-run")).rejects.toThrow("--weight");
    await expect(run(...args, "--weight", "100", "--dry-run")).rejects.toThrow("zero");
    await expect(run(...step("1", 1), "--weight", "0", "--dry-run")).rejects.toThrow("--weight");
    await expect(run(...step("1", 1), "--dry-run")).rejects.toThrow("--snapshot");
    for (const bad of ["2", "01", "1.0", "", "101"])
      await expect(run(...step(bad, 1), "--dry-run")).rejects.toThrow("--weight");
    await expect(run(...step("5", 1), "--dry-run", "--snapshot", snapshot)).rejects.toThrow(
      "one production",
    );
    await expect(run(...step("5", 1), "--write-production")).rejects.toThrow("one production");
    await expect(run(...step("1", 1), "--dry-run", "--snapshot", snapshot)).resolves.toMatchObject({
      weight: 1,
    });
    const weights = [0, 1, 5, 25, 5, 0, 1, 5, 25, 50, 100, 0, 1, 5, 25, 50, 100];
    for (const [index, weight] of weights.entries()) {
      if (!index) continue;
      await run(...step(String(weight), index), "--write-production");
    }
    await expect(run(...step("50", 1), "--write-production")).rejects.toThrow(PointerConflict);
    expect((await store.read()).audit.map((entry) => entry.state.weight)).toEqual(weights);
    const full = weights.length;
    const replacement = activation(next.artifactDir, previous.artifactDir, full);
    await expect(
      run(...replacement.with(0, "step"), "--weight", "0", "--write-production"),
    ).rejects.toThrow("unchanged");
    await run(...replacement, "--weight", "0", "--write-production");
    expect(await run("status")).toMatchObject({
      generation: full + 1,
      weight: 0,
      stable: next.version,
      emergencyFallback: next.version,
      candidate: previous.version,
    });
    for (const [offset, weight] of [1, 5, 25, 50, 100].entries())
      await run(
        ...replacement.with(0, "step").with(replacement.length - 1, String(full + 1 + offset)),
        "--weight",
        String(weight),
        "--write-production",
      );
    const base = full + 6;
    await host(shell, "19.2.10");
    const newHost = (await checkedHost(shell, "Production")).fingerprint;
    const current = await build(temp.path, app, newHost);
    const retained = await build(temp.path, app, newHost, "b".repeat(40));
    const changed = await build(temp.path, app, newHost, "c".repeat(40));
    const newImage = "sha256:" + digest("new gateway");
    const upgrade = activation(retained.artifactDir, current.artifactDir, base, newImage);
    for (const { artifactDir } of [retained, current, changed])
      await run(...archive, artifactDir, "--write-production");
    const phase = ["--phase", "prepare"];
    const field = app + "Host";
    await expect(run(...upgrade, "--host-only", "--write-production")).rejects.toThrow("phase");
    await expect(run(...upgrade, "--weight", "0", "--write-production")).rejects.toThrow(
      "host transition",
    );
    for (const dir of [retained.artifactDir, current.artifactDir]) {
      await expect(
        run(
          ...upgrade.map((arg) => (arg === dir ? changed.artifactDir : arg)),
          "--host-only",
          ...phase,
          "--write-production",
        ),
      ).rejects.toThrow("unchanged production graphs");
    }
    const rollbackHost = activation(next.artifactDir, previous.artifactDir, base + 2, image);
    await verifyRotation(app, run, shell, [
      {
        args: upgrade,
        from: fingerprint,
        to: newHost,
        target: newImage,
        version: current.version,
      },
      {
        args: rollbackHost,
        from: newHost,
        to: fingerprint,
        target: image,
        version: previous.version,
      },
    ]);

    const retainedPair = (generation: number, release = image) =>
      activation(next.artifactDir, previous.artifactDir, generation, release);
    await host(shell, "19.2.10");
    await run(
      ...upgrade.with(upgrade.length - 1, String(base + 4)),
      "--host-only",
      "--phase",
      "prepare",
      "--write-production",
    );
    await documentHost(shell);
    const retainedImage = retainedPair(base + 5);
    await expect(run(...retainedImage, "--weight", "0", "--write-production")).rejects.toThrow(
      "host transition",
    );
    const readback = join(temp.path, "abort.json");
    const finish = [
      "--host-only",
      "--phase",
      "finish",
      "--readback",
      readback,
      "--write-production",
    ];
    await writeJson(readback, hostReadback(app, image, fingerprint, previous.version, base + 5));
    await expect(run(...retainedPair(base + 5, newImage), ...finish)).rejects.toThrow(
      "transition target",
    );
    await expect(
      run(...retainedPair(base + 5, "sha256:" + digest("unknown")), ...finish),
    ).rejects.toThrow("Invalid production release pointer");
    {
      using clock = vi.spyOn(Date, "now");
      const readObject = io.object.getMockImplementation()!;
      const expired = Date.now() + 16 * 60_000;
      io.object.mockImplementationOnce(async (...inputs) => {
        await readObject(...inputs);
        clock.mockReturnValue(expired);
      });
      await expect(run(...retainedImage, ...finish)).rejects.toThrow("readback");
      expect((await store.read()).generation).toBe(base + 5);
    }
    await run(...retainedImage, ...finish);
    const aborted = await run("status");
    expect(aborted).toMatchObject({
      generation: base + 6,
      hostFingerprint: [fingerprint],
      "x-od-release": image,
      stable: next.version,
      candidate: previous.version,
    });
    expect(aborted).not.toHaveProperty(field);
    await run(
      ...retainedPair(base + 6, newImage),
      "--host-only",
      "--phase",
      "prepare",
      "--write-production",
    );
    const same = await store.read();
    expect(same).toMatchObject({
      generation: base + 7,
      hostFingerprint: [fingerprint],
      [field]: { fingerprint, rolloutId: imageRollout(newImage) },
    });
    await store.compareAndSwap(
      base + 7,
      { ...readState(same), kill: true },
      { source: "guard", actor: "guard", reason: "incident", at: new Date().toISOString() },
    );
    await writeJson(readback, hostReadback(app, newImage, fingerprint, next.version, base + 8));
    await run(...retainedPair(base + 8, newImage), ...finish);
    const killed = await run("status");
    expect(killed).toMatchObject({
      generation: base + 9,
      weight: 100,
      hostFingerprint: [fingerprint],
      "x-od-release": newImage,
      kill: true,
      stable: next.version,
      emergencyFallback: next.version,
      candidate: previous.version,
    });
    expect(killed).not.toHaveProperty(field);

    await expect(
      run(...retainedPair(base + 9), "--host-only", "--phase", "prepare", "--write-production"),
    ).rejects.toThrow("kill");
    expect(await run("status")).toEqual(killed);
  },
);

it("bounds stalled production reads inside the sibling lease", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const read = motionStartupReader(
      async () => undefined,
      "/unused",
      { products: [] },
      () => new Promise(() => {}),
      GAME_PRODUCT,
      "prod",
      image,
    );
    const pending = read();
    await vi.advanceTimersByTimeAsync(4000);
    expect((await pending)()).toEqual({ mismatch: true, unavailable: true });
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  lane.service,
  lane.motion,
  fixedGame,
  GAME_FIXTURE_ORIGIN,
  STAGING_GAME_SERVICE,
  STAGING_MOTION_SERVICE,
])("refuses the non-production service %s", (serviceUrl) => {
  expect(() =>
    productionRegistry({
      ...registry,
      products: [
        { name: "game", serviceUrl },
        { name: "motion", serviceUrl: "http://motion.example" },
      ],
    }),
  ).toThrow("production product registry");
});

it.each(["Game (Test fixture)", "Synthetic staging Game", "Test-only Game pointer fixture"])(
  "rejects signed fixture %s",
  async (title) => {
    using temp = tempDirectory("od-fixture-");
    const { envelope } = await build(temp.path, "game", digest("host"), body.source, title);
    await expect(signedRelease(envelope, "game", key)).rejects.toThrow("Fixture graph");
  },
);

it("accepts signatures from any active Ed25519 key and rejects unrelated or malformed key sets", async () => {
  using temp = tempDirectory("od-rotation-");
  const { envelope, version } = await build(temp.path, "game", digest("host"));
  const current = await key("game");
  const rotated = generateKeyPairSync("ed25519");
  const next = rotated.publicKey.export({ format: "pem", type: "spki" }).toString();
  const ring = async () => next + "\n" + current;
  const signature = sign(
    null,
    Buffer.from("od-platform:prod:game:" + version),
    rotated.privateKey,
  ).toString("base64");
  await expect(signedRelease(envelope, "game", ring)).resolves.toEqual(envelope.release);
  await expect(signedRelease({ ...envelope, signature }, "game", ring)).resolves.toEqual(
    envelope.release,
  );
  await expect(
    signedRelease(envelope, "game", async () => next + (await key("motion"))),
  ).rejects.toThrow("signature");
  const other = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .publicKey.export({ format: "pem", type: "spki" })
    .toString();
  await expect(signedRelease(envelope, "game", async () => current + other)).rejects.toThrow(
    "Ed25519",
  );
  await expect(signedRelease(envelope, "game", async () => current + "invalid")).rejects.toThrow(
    "SPKI",
  );
});

it("requests owned S3 objects with checksums and withholds files without a SHA-256", async () => {
  configure();
  using temp = tempDirectory("od-prod-s3-");
  const { envelope, version } = await build(temp.path, "game", digest("host"));
  const client = S3Client.prototype as unknown as {
    send: (command: GetObjectCommand) => Promise<{ Body: Readable; ContentLength: number }>;
  };
  const send = vi.spyOn(client, "send").mockImplementation(async (command) => {
    const text = command.input.Key?.endsWith("/release.json") ? JSON.stringify(envelope) : payload;
    return { Body: Readable.from([Buffer.from(text)]), ContentLength: Buffer.byteLength(text) };
  });
  const store = appArtifactArchive(
    readAssetArchive(production.prefix)!,
    "game",
    production.prefix,
    key,
  );
  const app = new Hono();
  app.get("*", store.serve);
  const response = await app.request(motionReleaseBase(version, "game") + "App.js");
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(payload);
  expect(send.mock.calls.map(([command]) => command.input)).toEqual(
    ["release.json", "files/App.js"].map((file) => ({
      Bucket: production.bucket,
      Key: production.prefix + "game/" + version + "/" + file,
      ExpectedBucketOwner: production.account,
      ChecksumMode: "ENABLED",
    })),
  );
});

it("keeps paired production Game identity separate from verified billing", async () => {
  using temp = tempDirectory("od-paired-handoff-");
  const { mounted } = await deliveryFixture(temp.path);
  const data = { billing: { plan: "free", balanceUsd: "8" }, upgradeHandoffEnabled: true };
  const send = async (req: Request) =>
    req.url.endsWith("/auth/me") ? identity() : Response.json(data);
  using fixture = await productionFixture(allRoutes, { ...mounted, fetch: send });
  const summary = await fixture.read("/api/game/account/summary", gameOnly);
  expect(summary.status).toBe(200);
  expect(JSON.parse(summary.body)).not.toHaveProperty("upgradeHandoffEnabled");
  for (const headers of [gameOnly, signedIn]) {
    const result = await fixture.read(pairedBilling, headers);
    expect(JSON.parse(result.body)).toEqual(data);
  }
});

it.each([
  { app: "game", path: "/studios/game" },
  { app: "motion", path: "/motion" },
] as const)(
  "selects stable and candidate consistently on both $app replicas at approved weights",
  async ({ app, path }) => {
    using temp = tempDirectory("od-weight-");
    const fixture = await deliveryFixture(temp.path);
    const fallback = await build(temp.path, app, fixture.fingerprint, "b".repeat(40));
    const metadata = (version: string) => `/${production.prefix}${app}/${version}/release.json`;
    fixture.objects.set(metadata(fallback.version), JSON.stringify(fallback.envelope));
    const { pointer } = fixture[app];
    pointer.stable = fallback.version;
    pointer.emergencyFallback = fallback.version;
    pointer.kill = true;
    const subject = { kind: "account", id: "2" } as const;
    const member = { statisticsConsent: true, subject };
    const audience = vi.fn<NonNullable<GatewayOptions["productionAudience"]>>(async () => member);
    const read = async (headers = {}, authority = true) => {
      using server = await productionFixture(allRoutes, {
        ...fixture.mounted,
        fetch: async () => identity(subject.id),
        releaseAudience: audience,
        ...(authority && { productionAudience: audience }),
      });
      return await server.read(path, { "Sec-Fetch-Dest": "document", ...headers });
    };
    expect((await read()).body).toContain(fallback.version);
    pointer.weight = 0;
    expect((await read()).body).toContain(fallback.version);
    pointer.kill = false;
    expect((await read()).body).toContain(fallback.version);
    pointer.weight = 25;
    expect((await read(signedIn, false)).body).toContain(fallback.version);
    vi.stubEnv("OD_PROD_APP_DELIVERY", "1");
    vi.stubEnv("OD_ACCOUNT_ROLLOUT", "1");
    expect((await read(signedIn, false)).body).toContain(pointer.candidate);
    expect((await read({}, false)).body).toContain(fallback.version);
    vi.stubEnv("OD_ACCOUNT_ROLLOUT", "0");
    expect((await read({ DNT: "1" })).body).toContain(fallback.version);
    expect((await read({ "Sec-GPC": "1" })).body).toContain(fallback.version);
    expect(audience).not.toHaveBeenCalled();
    for (const weight of [5, 25, 25, 50, 5, 0, 100]) {
      pointer.weight = weight;
      pointer.generation++;
      const candidate = weight >= 25;
      const result = await read();
      expect(result.body).toContain(candidate ? pointer.candidate : fallback.version);
      expect(result.body).not.toContain(candidate ? fallback.version : pointer.candidate);
    }
    pointer.weight = 50;
    audience.mockRejectedValueOnce(new Error("unavailable"));
    expect((await read()).body).toContain(fallback.version);
    audience.mockResolvedValueOnce({ statisticsConsent: false, subject });
    expect((await read()).body).toContain(fallback.version);
    const descriptor = metadata(pointer.candidate);
    const signed = fixture.objects.get(descriptor)!;
    fixture.objects.set(
      descriptor,
      JSON.stringify({ ...JSON.parse(signed), signature: Buffer.alloc(64).toString("base64") }),
    );
    expect((await read()).status).toBe(503);
    fixture.objects.set(descriptor, signed);
    pointer.weight = 42;
    expect((await read()).status).toBe(503);
    Object.assign(pointer, { weight: 0, rules: [{ kind: "internal" }] });
    expect((await read()).status).toBe(503);
  },
);

it.each([
  { app: "game", path: "/studios/game", other: "motion", otherPath: "/motion" },
  { app: "motion", path: "/motion", other: "game", otherPath: "/studios/game" },
] as const)(
  "binds both production $app images to their own signed graphs during a rotation",
  async ({ app, path, other, otherPath }) => {
    using temp = tempDirectory("od-rotation-");
    const fixture = await deliveryFixture(temp.path);
    const { mounted, fingerprint, objects } = fixture;
    const { pointer, version } = fixture[app];
    const shell = join(temp.path, "next");
    await documentHost(shell);
    await host(shell, "19.2.10");
    const next = (await checkedHost(shell, "Production")).fingerprint;
    const graph = await build(temp.path, app, next);
    const newImage = "sha256:" + digest("new");
    const fallback = await build(temp.path, app, next, "b".repeat(40));
    const field = app + "Host";
    const binding = {
      fingerprint: next,
      rolloutId: imageRollout(newImage),
      stable: fallback.version,
      candidate: graph.version,
    };
    function archive(item: typeof graph, product: string = app) {
      objects.set(
        "/" + production.prefix + product + "/" + item.version + "/release.json",
        JSON.stringify(item.envelope),
      );
    }
    archive(graph);
    async function page(shellDir: string, releaseId: string, route = path) {
      using server = await productionFixture(allRoutes, { ...mounted, shellDir, releaseId });
      return await server.read(route);
    }
    async function serves(dir: string, release: string, expected: string, route = path) {
      const result = await page(dir, release, route);
      expect(result.status).toBe(200);
      expect(result.body).toContain(expected);
    }
    Object.assign(pointer, {
      [field]: { ...binding, fingerprint, stable: pointer.stable, candidate: version },
    });
    await serves(temp.path, image, version);
    await serves(temp.path, newImage, version);
    const transition = { [field]: binding, hostFingerprint: [next, fingerprint] };
    Object.assign(pointer, transition);
    const sibling = await build(temp.path, other, next);
    const siblingFallback = await build(temp.path, other, next, "b".repeat(40));
    archive(sibling, other);
    archive(siblingFallback, other);
    Object.assign(fixture[other].pointer, {
      hostFingerprint: [fingerprint, next],
      [other + "Host"]: { ...binding, stable: siblingFallback.version, candidate: sibling.version },
    });
    await serves(temp.path, image, version);
    await serves(shell, newImage, graph.version);
    await serves(temp.path, image, fixture[other].version, otherPath);
    await serves(shell, newImage, sibling.version, otherPath);
    Object.assign(fixture[other].pointer, transition);
    expect((await page(temp.path, image, otherPath)).status).toBe(503);
    expect((await page(shell, image)).status).toBe(503);
    expect((await page(temp.path, newImage)).status).toBe(503);
    expect((await page(shell, "sha256:" + digest("unknown"))).status).toBe(503);
    pointer.kill = true;
    expect((await page(shell, newImage)).status).toBe(503);
    archive(fallback);
    const original = await build(temp.path, app, fingerprint, "b".repeat(40));
    archive(original);
    pointer.stable = original.version;
    pointer.emergencyFallback = original.version;
    await serves(temp.path, image, original.version);
    const killed = await page(shell, newImage);
    expect(killed.status).toBe(200);
    expect(killed.body).toContain(fallback.version);
    expect(killed.body).not.toContain(graph.version);
    pointer.weight = 0;
    expect((await page(shell, newImage)).status).toBe(503);
    pointer.kill = false;
    expect((await page(temp.path, image)).status).toBe(503);
    pointer.weight = 50;
    expect((await page(shell, newImage)).status).toBe(503);
  },
);

function hostReadback(
  app: string,
  target: string,
  fingerprint: string,
  version: string,
  generation: number,
) {
  const pod = { image: target, ready: true, fingerprint, version, generation };
  return {
    partition: "prod#" + app,
    observedAt: new Date().toISOString(),
    drained: true,
    pods: [
      { ...pod, uid: randomUUID() },
      { ...pod, uid: randomUUID() },
    ],
  };
}

async function verifyRotation(
  app: string,
  run: (...args: string[]) => ReturnType<typeof productionRelease>,
  shell: string,
  steps: { args: string[]; from: string; to: string; target: string; version: string }[],
) {
  const field = app + "Host";
  const snapshot = join(shell, "../status.json");
  const readback = join(shell, "../pods.json");
  for (const { args, from, to, target, version } of steps) {
    const generation = Number(args.at(-1));
    const begin = [...args, "--host-only", "--phase", "prepare"];
    await writeJson(snapshot, await run("status"));
    await run(...begin, "--dry-run", "--snapshot", snapshot);
    await run(...begin, "--write-production");
    await expect(run(...begin, "--write-production")).rejects.toThrow(PointerConflict);
    const pair = await run("status");
    expect(pair).toMatchObject({
      generation: generation + 1,
      hostFingerprint: [from, to],
      [field]: { rolloutId: imageRollout(target), candidate: version },
    });
    const finish = [
      ...args.with(args.length - 1, String(generation + 1)),
      "--host-only",
      "--phase",
      "finish",
      "--readback",
      readback,
    ];
    const evidence = hostReadback(app, target, to, version, generation + 1);
    await writeJson(readback, { ...evidence, drained: false });
    await expect(run(...finish, "--write-production")).rejects.toThrow("readback");
    await writeJson(readback, {
      ...evidence,
      partition: app === GAME_PRODUCT ? "prod#motion" : "prod#game",
    });
    await expect(run(...finish, "--write-production")).rejects.toThrow("readback");
    await writeJson(readback, evidence);
    await writeJson(snapshot, pair);
    await run(...finish, "--dry-run", "--snapshot", snapshot);
    await run(...finish, "--write-production");
    const final = await run("status");
    expect(final).toMatchObject({
      generation: generation + 2,
      hostFingerprint: [to],
      candidate: version,
      "x-od-release": target,
    });
    expect(final).not.toHaveProperty(field);
    await documentHost(shell);
  }
}
