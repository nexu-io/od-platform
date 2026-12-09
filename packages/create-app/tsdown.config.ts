import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { "create-app": "src/main.ts" },
  format: "esm",
  platform: "node",
  fixedExtension: false,
  dts: { generator: "oxc" },
  exports: false,
  failOnWarn: true,
});
