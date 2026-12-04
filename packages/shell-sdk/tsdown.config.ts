import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsdown";

const reactDir = resolve(dirname(fileURLToPath(import.meta.url)), "src/react");

export default defineConfig({
  entry: { index: "src/index.ts", react: "src/react/index.ts" },
  format: "esm",
  platform: "neutral",
  dts: { generator: "oxc" },
  exports: false,
  deps: {
    // React is a peer dependency: the build fails if any package code ends up in the bundle,
    // and the output may import only these packages.
    neverBundle: [/^react(?:\/|$)/],
    onlyBundle: [],
    onlyImport: ["react", "@open-design/contracts", "@open-design/shell-sdk"],
  },
  plugins: [
    {
      // The react entry imports the core SDK through the package itself, so both entries stay
      // single files with readable declarations and share one copy of the core.
      name: "react-imports-package",
      resolveId(source, importer) {
        if (!importer || source !== "../index.ts") return null;
        if (!dirname(importer).startsWith(reactDir)) return null;
        return { id: "@open-design/shell-sdk", external: true };
      },
    },
  ],
});
