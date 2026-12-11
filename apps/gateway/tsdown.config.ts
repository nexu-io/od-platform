import { defineConfig } from "tsdown";
import { validatePublishedFeatureTree } from "./validate-feature-tree.ts";

validatePublishedFeatureTree();

export default defineConfig({
  entry: { main: "src/main.ts", "game-fixture-app": "../../fixtures/game-test/app.mjs" },
  format: "esm",
  platform: "node",
  dts: false,
  exports: false,
});
