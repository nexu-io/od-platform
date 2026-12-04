import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsdown";

const testingDir = resolve(dirname(fileURLToPath(import.meta.url)), "src/testing");

export default defineConfig({
  entry: { index: "src/index.ts", testing: "src/testing/index.ts" },
  format: "esm",
  platform: "neutral",
  dts: { generator: "oxc" },
  exports: false,
  plugins: [
    {
      // The testing entry imports the contract through the package itself, so both entries
      // stay single files with readable declarations and share one copy of the runtime.
      name: "testing-imports-package",
      resolveId(source, importer) {
        if (!importer || !source.startsWith("../")) return null;
        if (!dirname(importer).startsWith(testingDir)) return null;
        return { id: "@open-design/contracts", external: true };
      },
    },
  ],
});
