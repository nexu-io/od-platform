import { expect, it, vi } from "vitest";
import { productApiPrefix, productBinding } from "@opendesignai/contracts";
import { GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import { createShell } from "../shell.ts";
import type { HistoryCoordinator } from "../routing/history.ts";
import { gameFixtureLoader } from "./game-fixture-loader.ts";

it("requires the Test registry marker and binds Game tracking through its manifest", async () => {
  expect(gameFixtureLoader.sourceFor({ name: "game" })).toBeUndefined();
  expect(
    gameFixtureLoader.sourceFor({ name: "motion", features: { platformGameFixture: true } }),
  ).toBeUndefined();
  const shell = createShell({
    registry: {
      products: [{ name: "motion" }, { name: "game", features: { platformGameFixture: true } }],
    },
    loaders: [gameFixtureLoader],
    history: {} as HistoryCoordinator,
    ask: () => true,
    setDocumentTitle() {},
    defaultTitle: "OpenDesign",
  });
  const game = shell.products.find(({ name }) => name === GAME_PRODUCT)!;
  expect(game.negotiation?.load).toBe(true);
  expect(game.source?.kind).toBe("fixture");
  expect(productBinding(game.manifest!)).toMatchObject({
    product: "game",
    basePath: "/studios/game",
    apiPrefix: productApiPrefix(GAME_PRODUCT),
    trackingProduct: "opengame",
  });
  const track = vi
    .spyOn(shell.tracking, "track")
    .mockResolvedValue({ ok: true, data: { accepted: true } });
  const provider = shell.providersFor(game.name).find(({ id }) => id === "tracking@1")!;
  await provider.methods.track!({ event: "session_start" }, { product: game.name, emit: () => 0 });
  expect(track).toHaveBeenCalledWith("opengame", { event: "session_start" }, undefined);
});
