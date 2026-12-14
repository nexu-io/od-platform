import { it, expect, vi } from "vitest";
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
