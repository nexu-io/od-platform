import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STAGING_MOTION_SERVICE } from "../../../registry/staging-release.ts";
import { GAME_FIXTURE_MODULE } from "../../../registry/game-fixture.ts";
import { createGateway } from "./app.ts";

const registry = { products: [{ name: "motion", serviceUrl: STAGING_MOTION_SERVICE }] };
const optedIn = { ...registry, links: { gameTestFixture: "/game/app" } };
let shellDir: string;
beforeEach(async () => {
  shellDir = await mkdtemp(join(tmpdir(), "od-game-fixture-"));
  await writeFile(join(shellDir, "index.html"), '<head></head><div id="root"></div>');
});
afterEach(async () => rm(shellDir, { recursive: true, force: true }));

it.each(
  ["test", "staging"].flatMap((deployment) =>
    ["/game/app", "/studios/game"].map((marker) => [deployment, marker] as const),
  ),
)(
  "exposes the opt-in fixture in %s with marker %s without calling an upstream",
  async (deployment, marker) => {
    const fetch = vi.fn<(request: Request) => Promise<Response>>();
    const gateway = createGateway({
      registry: { ...registry, links: { gameTestFixture: marker } },
      shellDir,
      deployment,
      fetch,
    });
    expect(await (await gateway.request("/__od/registry")).json()).toEqual({
      products: [{ name: "motion" }, { name: "game", features: { platformGameFixture: true } }],
      home: "/studios/game",
      links: { gameTestFixture: "/studios/game" },
    });
    expect((await gateway.request("/game/app/editor/fixture")).status).toBe(200);
    const module = await gateway.request(GAME_FIXTURE_MODULE);
    expect(module.status).toBe(200);
    expect(module.headers.get("content-type")).toContain("javascript");
    expect(module.headers.get("cache-control")).toBe("no-store");
    expect(module.headers.get("x-content-type-options")).toBe("nosniff");
    expect(module.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(await module.text()).toContain("export function mount");
    expect(await (await gateway.request("/api/game/healthz")).json()).toEqual({
      ok: true,
      fixture: true,
    });
    expect((await gateway.request("/api/game/projects", { method: "POST" })).status).toBe(404);
    expect((await gateway.request("/auth/game/me")).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each([
  ["test", false],
  ["staging", false],
  ["prod", true],
  ["gr-a", true],
  ["", true],
] as const)("keeps the fixture unavailable in %s (opt-in %s)", async (deployment, optIn) => {
  const gateway = createGateway({ registry: optIn ? optedIn : registry, shellDir, deployment });
  expect(await (await gateway.request("/__od/registry")).json()).toMatchObject({
    products: [{ name: "motion" }],
  });
  expect((await gateway.request(GAME_FIXTURE_MODULE)).status).toBe(404);
  expect((await gateway.request("/api/game/healthz")).status).toBe(404);
});

it.each(["test", "staging"])(
  "never replaces a registered Game or runs without Motion in %s",
  (deployment) => {
    const fixture = { shellDir, deployment };
    expect(() => createGateway({ ...fixture, registry: { ...optedIn, products: [] } })).toThrow(
      /requires Motion/,
    );
    expect(() =>
      createGateway({
        ...fixture,
        registry: { ...optedIn, products: [...registry.products, { name: "game" }] },
      }),
    ).toThrow(/cannot replace/);
  },
);

it.each([
  "/studios/game/",
  "/studios/gamemaker",
  "/Studios/game",
  "/game/app/",
  "/game",
  "https://fixture.invalid/game/app",
  "",
])("does not admit an inexact staging marker %s", async (marker) => {
  const gateway = createGateway({
    registry: { ...registry, links: { gameTestFixture: marker } },
    shellDir,
    deployment: "staging",
  });
  expect((await gateway.request(GAME_FIXTURE_MODULE)).status).toBe(404);
});

it("rejects staging fixture plus app delivery", () => {
  expect(() =>
    createGateway({
      registry: { ...optedIn, appDelivery: ["other"] },
      shellDir,
      deployment: "staging",
    }),
  ).toThrow(/cannot coexist/);
});
