import { defineConfig } from "tsdown";
import featureTree from "../../registry/feature-tree.json" with { type: "json" };
import { validateFeatureTree } from "../../registry/feature-tree.ts";

for (const warning of validateFeatureTree(
  featureTree,
  featureTree,
  new Date().toISOString().slice(0, 10),
))
  console.warn(warning);

export default defineConfig({
  entry: { main: "src/main.ts", "game-fixture-app": "../../fixtures/game-test/app.mjs" },
  format: "esm",
  platform: "node",
  dts: false,
  exports: false,
});
