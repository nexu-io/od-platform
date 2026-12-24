import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsdown";

const testingDir = resolve(dirname(fileURLToPath(import.meta.url)), "src/testing");

export default defineConfig({
  entry: {
    rollout: "src/rollout/index.ts",
    index: "src/index.ts",
    testing: "src/testing/index.ts",
  },
  format: "esm",
  platform: "neutral",
  dts: { generator: "oxc" },
  exports: false,
  // Check the package as it will be published, after every build: publint for package.json
  // (exports, files, types), attw for the declarations each entry resolves to under Node's ESM
  // and bundler resolution (the package is ESM only). A problem fails the build.
  publint: { level: "suggestion" },
  attw: { profile: "esm-only", level: "error" },
  failOnWarn: true,
  plugins: [
    {
      // The testing entry imports the contract through the package itself, so both entries
      // stay single files with readable declarations and share one copy of the runtime.
      name: "testing-imports-package",
      resolveId(source, importer) {
        if (!importer || !source.startsWith("../")) return null;
        if (!dirname(importer).startsWith(testingDir)) return null;
        return { id: "@opendesignai/contracts", external: true };
      },
    },
  ],
});
