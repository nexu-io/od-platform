import { afterEach, expect, it, vi } from "vitest";
import { overlayOrigin, ogsdBase, ogsdOrigin, ogsdApi } from "../../../../registry/ogsd-game.ts";
import { productionGameShell, productionOrigin } from "../../../../registry/production-site.ts";
import { parsePublicRegistry } from "../registry.ts";
import { gameReturn } from "./ogsd.ts";

vi.mock("../registry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../registry.ts")>()),
  shellAssetBase: "/studios/game/_shell",
}));

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])(
  "recognizes an independent Test Game shell with pairing %s",
  (pairedGame) => {
    const settings = {
      ogsdGame: true,
      testOverlay: true,
      pairedGame,
      products: [{ name: "game" }],
      shellAssetPrefix: productionGameShell,
      services: { product: ogsdApi, auth: "/auth" },
    };
    const path = ogsdBase + "/deep/link";
    for (const origin of [ogsdOrigin, productionOrigin]) {
      vi.stubGlobal("location", new URL(path, origin));
      expect(parsePublicRegistry(settings)).toBeUndefined();
    }
    vi.stubGlobal("location", new URL(path, overlayOrigin));
    expect(parsePublicRegistry(settings)).toMatchObject({ ogsdGame: true, pairedGame });
    expect(parsePublicRegistry({ ...settings, testOverlay: false })).toBeUndefined();
    expect(gameReturn(path)).toBe(path);
    expect(gameReturn(productionGameShell + "/assets/main.js")).toBe(ogsdBase);
  },
);
