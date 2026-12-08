import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { defineConfig, normalizePath, type Plugin, type Rolldown } from "vite";
import {
  MOTION_PACKAGE,
  MOTION_PRODUCT,
  isReleaseFile,
  sharedPackage,
  sharedSpecifiers,
} from "../../../registry/motion-delivery.ts";
import { compositionFile } from "../env.ts";
import { finalSymbols } from "./final-symbols.ts";

if (!compositionFile) throw new Error("Compose the Motion package before building its release");
const require = createRequire(compositionFile);
const metadata = require.resolve(`${MOTION_PACKAGE}/open-design.json`);
const entry = resolve(dirname(metadata), "App.js");
const distribution = `${normalizePath(dirname(entry))}/`;
const peers = JSON.parse(readFileSync(resolve(dirname(entry), "../package.json"), "utf8")) as {
  peerDependencies: Record<string, string>;
};

function motionMetadata(): Plugin {
  return {
    name: "od:motion-release",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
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
    },
  };
}

function exploreChunk(id: string, context: Rolldown.ChunkingContext) {
  if (!id.startsWith(distribution) || !id.endsWith(".js")) return;
  const callers = new Set([id]);
  let explore = false;
  for (const caller of callers) {
    const module = context.getModuleInfo(caller);
    if (!module || module.isEntry) return;
    const isExplore = /^ExploreStudios-[\w-]+\.js$/.test(basename(caller));
    // A shared module in this group would load the Explore view on its other routes.
    if (module.dynamicImporters.length > 0 && !isExplore) return;
    explore ||= isExplore;
    for (const importer of module.importers) callers.add(importer);
  }
  if (explore) return "ExploreStudios";
}

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [...finalSymbols(MOTION_PRODUCT), motionMetadata()],
  build: {
    manifest: true,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4500,
    rolldownOptions: {
      input: { App: entry },
      external: (id) =>
        sharedSpecifiers.some((name) => id === name || id.startsWith(`${sharedPackage(name)}/`)),
      preserveEntrySignatures: "allow-extension",
      output: {
        codeSplitting: {
          groups: [{ name: exploreChunk, includeDependenciesRecursively: false }],
        },
      },
    },
  },
});
