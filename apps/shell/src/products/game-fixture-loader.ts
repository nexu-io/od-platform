import manifest from "../../../../registry/game-fixture.json" with { type: "json" };
import { GAME_FIXTURE_FEATURE, GAME_FIXTURE_MODULE } from "../../../../registry/game-fixture.ts";
import type { ProductLoader } from "./sources.ts";

export const gameFixtureLoader: ProductLoader = {
  sourceFor: ({ name, features }) =>
    name === manifest.name && features?.[GAME_FIXTURE_FEATURE] === true
      ? {
          kind: "fixture",
          manifest,
          async load(expose) {
            if (expose !== manifest.od.app.mount.expose) throw new Error("Invalid fixture entry");
            const path = GAME_FIXTURE_MODULE;
            return import(/* @vite-ignore */ path);
          },
        }
      : undefined,
};
