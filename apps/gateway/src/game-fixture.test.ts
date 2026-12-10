import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GAME_FIXTURE_MODULE } from "../../../registry/game-fixture.ts";
import { createGateway } from "./app.ts";

const registry = { products: [{ name: "motion", serviceUrl: "http://motion.example" }] };
const optedIn = { ...registry, links: { gameTestFixture: "/game/app" } };
let shellDir: string;
beforeEach(async () => {
  shellDir = await mkdtemp(join(tmpdir(), "od-game-fixture-"));
  await writeFile(join(shellDir, "index.html"), '<head></head><div id="root"></div>');
});
afterEach(async () => rm(shellDir, { recursive: true, force: true }));

it("exposes the fixture only through a Test opt-in, without calling an upstream", async () => {
  const fetch = vi.fn<(request: Request) => Promise<Response>>();
  const gateway = createGateway({
    registry: optedIn,
    shellDir,
    deployment: "test",
    fetch,
  });
  expect(await (await gateway.request("/__od/registry")).json()).toEqual({
    products: [{ name: "motion" }, { name: "game", features: { platformGameFixture: true } }],
    home: "/game/app",
    links: { gameTestFixture: "/game/app" },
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
});

it.each([
  ["test", false],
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

it("never replaces a registered Game or runs without Motion", () => {
  const fixture = { shellDir, deployment: "test" };
  expect(() => createGateway({ ...fixture, registry: { ...optedIn, products: [] } })).toThrow(
    /requires Motion/,
  );
  expect(() =>
    createGateway({
      ...fixture,
      registry: { ...optedIn, products: [...registry.products, { name: "game" }] },
    }),
  ).toThrow(/cannot replace/);
});
