import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    vite: "src/vite.ts",
    "od-app": "src/cli/main.ts",
    "mount-route": "src/cli/mount-route.ts",
  },
  format: "esm",
  platform: "node",
  fixedExtension: false,
  clean: false,
  dts: { generator: "oxc" },
  exports: false,
  publint: { level: "suggestion" },
  attw: { profile: "esm-only", level: "error" },
  failOnWarn: true,
});
