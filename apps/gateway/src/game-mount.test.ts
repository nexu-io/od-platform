import { it, expect, vi } from "vitest";
import mount from "../../../registry/game-mount.json" with { type: "json" };
import { createGateway } from "./app.ts";
import { initialPointer } from "./pointers/model.ts";
import { GAME_TEST_SERVICE, gamePointerApp, mountedReader, readTestGame } from "./game-mount.ts";
import { parseRegistry, publishRegistry } from "./registry.ts";

const partition = "game-mount-1214";
const table = "refly-test-od-release-pointers";
const registry = {
  products: [{ name: "game", serviceUrl: GAME_TEST_SERVICE }],
  appDelivery: ["game"],
  gameTestPartition: partition,
};

it("pins the fixed Test mount to the isolated Orbit service and preview origin", () => {
  expect(GAME_TEST_SERVICE).toBe(
    "http://opengame-0-42c8cb46.orbit-opengame-42c8cb46.svc.cluster.local:4173",
  );
  expect(mount.previewOrigin).toBe("https://preview-opengame-mfe-mount-od.powerformer.net");
  for (const serviceUrl of [
    "http://opengame-api.opengame.svc.cluster.local",
    mount.serviceUrl.replace(":4173", ""),
    mount.serviceUrl.replace(":4173", ":4174"),
    mount.serviceUrl.replace(".cluster.local", ""),
    mount.serviceUrl.replace("http:", "https:"),
    mount.serviceUrl + "/",
  ]) {
    const products = [{ name: "game", serviceUrl }];
    expect(() => parseRegistry(JSON.stringify({ ...registry, products }))).toThrow(
      "gameTestPartition requires isolated fixed Test Game delivery",
    );
  }
});

it("keeps the partition private and rejects misbound registries", () => {
  const parsed = parseRegistry(JSON.stringify(registry));
  expect(publishRegistry(parsed)).toEqual({ products: [{ name: "game" }] });
  for (const invalid of [
    { gameTestPartition: "game" },
    { gameTestPartition: "design" },
    { appDelivery: [] },
    { products: [{ name: "game", serviceUrl: "https://other.invalid" }] },
    { links: { gameTestFixture: "/game/app" } },
  ])
    expect(() => parseRegistry(JSON.stringify({ ...registry, ...invalid }))).toThrow(
      "invalid product registry",
    );
  expect(() => createGateway({ registry, deployment: "staging" })).toThrow("fixed Test");
});

it("binds only the reserved Test partition to Game and never falls back on misses", async () => {
  const key = gamePointerApp("game", partition, "test", table, "us-east-1");
  expect(key).toBe(partition);
  expect(gamePointerApp("motion", partition, "test", table, "us-east-1")).toBe("motion");
  expect(gamePointerApp("game", undefined, "test", table, "us-east-1")).toBe("game");
  for (const [id, env, name, region] of [
    ["game", "test", table, "us-east-1"],
    [partition, "prod", table, "us-east-1"],
    [partition, "test", "other", "us-east-1"],
    [partition, "test", table, "other"],
  ])
    expect(() => gamePointerApp("game", id, env, name, region)).toThrow(
      "Invalid fixed Test Game pointer",
    );
  const current = initialPointer({ app: key, environment: "test" });
  const read = mountedReader("game", key, async () => current);
  await expect(read()).rejects.toThrow("Missing isolated Game pointer");
  current.generation = 7;
  await expect(read()).resolves.toMatchObject({ generation: 7, app: "game" });
  current.app = "game";
  await expect(read()).rejects.toThrow("Missing isolated Game pointer");
});

it("only forwards public reads and does not relay sessions, access headers or redirects", async () => {
  const send = vi.fn<(request: Request) => Promise<Response>>(async () =>
    Response.json({ ok: true }, { headers: { "Set-Cookie": "other=value" } }),
  );
  const observe = {
    start: vi.fn<() => void>(),
    finish: vi.fn<(result: Response | null) => void>(),
  };
  const request = (path: string, method = "GET") =>
    readTestGame(
      new Request("https://fixed.invalid" + path, {
        method,
        headers: {
          cookie: "other=value",
          authorization: "private",
          "cf-access-jwt-assertion": "private",
        },
      }),
      send,
      1000,
      observe,
    );
  for (const path of [
    "/auth/game/me",
    "/api/game/projects",
    "/api/game/games/private",
    "/api/game/games%2Fprivate",
  ])
    expect((await request(path)).status).toBe(404);
  expect((await request("/api/game/games", "POST")).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
  expect(observe.start).not.toHaveBeenCalled();
  const response = await request("/api/game/games?limit=3&private=value");
  const upstream = send.mock.calls[0]![0];
  expect(upstream.url).toBe(GAME_TEST_SERVICE + "/cloud-api/games?limit=3");
  expect(Object.fromEntries(upstream.headers)).toEqual({ accept: "application/json" });
  expect(upstream.redirect).toBe("manual");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(await response.json()).toEqual({ ok: true });
  send.mockResolvedValueOnce(Response.redirect("https://other.invalid"));
  expect((await request("/api/game/healthz")).status).toBe(502);
  expect(observe.finish).toHaveBeenLastCalledWith(expect.objectContaining({ status: 302 }));
  send.mockRejectedValueOnce(new Error("unavailable"));
  expect((await request("/api/game/games")).status).toBe(502);
  expect(observe.start).toHaveBeenCalledTimes(3);
  expect(observe.finish).toHaveBeenLastCalledWith(null);
});

it("only reads the published bookmark and its isolated template preview", async () => {
  const base = `/api/game/games/${mount.template}`;
  const card = {
    id: mount.template,
    source: "template",
    status: "published",
    templatePublicationId: mount.publication,
  };
  const preview = `${base}/preview-url?kind=template&templatePublicationId=${mount.publication}`;
  const url = `${mount.previewOrigin}/motion-api/games/${mount.template}/play/entry?templatePublicationId=${mount.publication}`;
  const result = { url, isolated: true, kind: "template" };
  const send = vi.fn<(req: Request) => Promise<Response>>(async () => Response.json(card));
  const call = (path: string, method = "GET") =>
    readTestGame(
      new Request("https://fixed.invalid" + path, {
        method,
        headers: { cookie: "session=unused", authorization: "unused" },
      }),
      send,
      1000,
      { start: vi.fn<() => void>(), finish: vi.fn<() => void>() },
    );
  for (const path of [
    base + "/play/index.html",
    base + "/card?private=1",
    base + "/preview-url",
    preview + "&kind=template",
    preview + "&warm=0",
    preview + "&revision=private",
    preview.replace("template&", "project&"),
    preview.replace(mount.publication, "unpublished"),
    preview.replace(mount.template, "other"),
  ]) {
    expect((await call(path)).status).toBe(404);
  }
  expect((await call(preview, "POST")).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
  expect(await (await call(base + "/card")).json()).toEqual(card);
  send.mockResolvedValueOnce(Response.json({ ...card, source: "mine" }));
  expect((await call(base + "/card")).status).toBe(502);
  for (const suffix of ["", "&warm=1"]) {
    send.mockResolvedValueOnce(Response.json(result, { headers: { "Set-Cookie": "other=value" } }));
    const response = await call(preview + suffix);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(result);
    const upstream = send.mock.calls.at(-1)![0];
    expect(upstream.url).toBe(
      GAME_TEST_SERVICE + preview.replace("/api/game", "/cloud-api") + suffix,
    );
    expect(Object.fromEntries(upstream.headers)).toEqual({ accept: "application/json" });
    expect(upstream.redirect).toBe("manual");
  }
  for (const invalid of [
    { isolated: false },
    { kind: "project" },
    { url: url.replace(mount.previewOrigin, "https://preview.open-design.unsafe.powerformer.net") },
    { url: url.replace(mount.publication, "other") },
    { url: url.replace(mount.template, "other") },
  ]) {
    send.mockResolvedValueOnce(Response.json({ ...result, ...invalid }));
    expect((await call(preview)).status).toBe(502);
  }
});
