import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import {
  MOTION_PACKAGE,
  isReleaseFile,
  sharedPackage,
  sharedSpecifiers,
} from "../../../registry/motion-delivery.ts";
import { compositionFile } from "../env.ts";

if (!compositionFile) throw new Error("Compose the Motion package before building its release");
const require = createRequire(compositionFile);
const metadata = require.resolve(`${MOTION_PACKAGE}/open-design.json`);
const entry = resolve(dirname(metadata), "App.js");
const peers = JSON.parse(readFileSync(resolve(dirname(entry), "../package.json"), "utf8")) as {
  peerDependencies: Record<string, string>;
};

function motionMetadata(): Plugin {
  return {
    name: "od:motion-release",
    generateBundle(_options, bundle) {
      const shared = new Map<string, string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const specifier of [...chunk.imports, ...chunk.dynamicImports]) {
          if (Object.hasOwn(bundle, specifier)) continue;
          const peer = sharedSpecifiers.find((name) => name === specifier);
          const range = peer && peers.peerDependencies[sharedPackage(peer)];
          if (!range) this.error(`Motion imports an undeclared shared dependency: ${specifier}`);
          shared.set(specifier, range);
        }
      }
      for (const file of Object.keys(bundle)) {
        if (!file.startsWith(".vite/") && !isReleaseFile(file)) {
          this.error(`Invalid Motion asset path: ${file}`);
        }
      }
      this.emitFile({
        type: "asset",
        fileName: ".vite/motion.json",
        source: JSON.stringify({
          manifest: JSON.parse(readFileSync(metadata, "utf8")) as unknown,
          shared: Object.fromEntries([...shared].toSorted()),
        }),
      });
    },
  };
}

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [motionMetadata()],
  build: {
    manifest: true,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4500,
    rolldownOptions: {
      input: { App: entry },
      external: (id) =>
        sharedSpecifiers.some((name) => id === name || id.startsWith(`${sharedPackage(name)}/`)),
      preserveEntrySignatures: "strict",
    },
  },
});
