import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { main: "src/main.ts", "game-fixture-app": "../../fixtures/game-test/app.mjs" },
  format: "esm",
  platform: "node",
  dts: false,
  exports: false,
});
