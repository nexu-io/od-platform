import { expect, it, vi } from "vitest";
import { loadProductModule } from "../products/load.ts";
import type { ProductSource } from "../products/sources.ts";
import type { HistoryCoordinator } from "../routing/history.ts";
import { createShell } from "../shell.ts";
import { preloadStartupProduct } from "./startup-product.ts";

let version = 0;

function fixture(kind: ProductSource["kind"] = "package", refused = false) {
  const mount = vi.fn<() => void>();
  const source = (name: string): ProductSource => ({
    kind,
    version: String(++version),
    manifest: {
      specVersion: "1",
      name,
      version: "1.0.0",
      title: name,
      od: {
        kind: "product",
        capabilities: refused ? ["unsupported@1"] : [],
        app: { mount: { version: "1", expose: "./App" } },
      },
    },
    load: vi.fn<ProductSource["load"]>(async () => ({ mount })),
  });
  const motion = source("motion");
  const game = source("game");
  const sources = new Map([
    ["motion", motion],
    ["game", game],
  ]);
  const shell = createShell({
    registry: { products: [{ name: "motion" }, { name: "game" }], home: "/motion/explore" },
    loaders: [{ sourceFor: ({ name }) => sources.get(name) }],
    history: {} as HistoryCoordinator,
    ask: () => false,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
  });
  return { shell, motion, game, mount };
}

function location(path: string) {
  return new URL(path, "https://shell.invalid");
}

it.each([
  ["/", "motion"],
  ["/explore", "motion"],
  ["/motion/explore", "motion"],
  ["/motion/studios/game", "motion"],
  ["/settings/brand-kit", "motion"],
  ["/game/editor", "game"],
  ["/studios/game/editor", "game"],
  ["/game/app/editor", "game"],
  ["/game/%61pp/editor", "motion"],
  ["/studios/game", "game"],
  ["/studios/game/app/editor/p1", "game"],
  ["/studios/game/shorts", "motion"],
  ["/studios/game/arcade/level", "motion"],
  ["/?page=game&id=x", "game"],
  ["/game/application/editor", "motion"],
  ["/?page=settings", ""],
  ["/?page=settings&section=general", ""],
  ["/settings", ""],
  ["/settings/models", ""],
  ["/%73ettings/models", ""],
  ["/settings/unknown", ""],
  ["/MOTION/explore", ""],
  ["/%6dotion/explore", ""],
  ["/unknown", ""],
])("only preloads the product actually routed from %s", (path, expected) => {
  const { shell, motion, game, mount } = fixture();
  preloadStartupProduct(shell, location(path));
  const requested = Object.entries({ motion, game })
    .filter(([, source]) => vi.mocked(source.load).mock.calls.length > 0)
    .map(([name]) => name);
  expect(requested).toEqual(expected ? [expected] : []);
  expect(mount).not.toHaveBeenCalled();
});

it.each(["package", "remote"] as const)(
  "shares the pending %s import with the product route",
  async (kind) => {
    const { shell, motion, mount } = fixture(kind);
    const deferred = Promise.withResolvers<unknown>();
    vi.mocked(motion.load).mockReturnValueOnce(deferred.promise);
    preloadStartupProduct(shell, location("/"));
    const load = loadProductModule(shell.products[0]!);
    expect(motion.load).toHaveBeenCalledOnce();
    deferred.resolve({ mount });
    await expect(load).resolves.toEqual({ status: "ready", module: { mount } });
    expect(mount).not.toHaveBeenCalled();
  },
);

it.each(["package", "remote"] as const)("retries a rejected early %s import", async (kind) => {
  const { shell, motion } = fixture(kind);
  vi.mocked(motion.load).mockRejectedValueOnce(new Error("deployment changed"));
  preloadStartupProduct(shell, location("/"));
  await expect(loadProductModule(shell.products[0]!)).resolves.toMatchObject({
    status: "failed",
    reason: "import",
  });
  await expect(loadProductModule(shell.products[0]!)).resolves.toMatchObject({ status: "ready" });
  expect(motion.load).toHaveBeenCalledTimes(2);
});

it("does not call an unnegotiated source or the development runtime", () => {
  const refused = fixture("package", true);
  const dev = fixture("dev");
  preloadStartupProduct(refused.shell, location("/"));
  preloadStartupProduct(dev.shell, location("/"));
  expect(refused.motion.load).not.toHaveBeenCalled();
  expect(dev.motion.load).not.toHaveBeenCalled();
});
