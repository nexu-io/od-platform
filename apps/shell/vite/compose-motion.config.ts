import { readFileSync, realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { basename, dirname, sep } from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import shell from "../vite.config.ts";
import { motionShared } from "./motion-shared.ts";

export default defineConfig(({ mode }) =>
  mergeConfig(shell, {
    plugins: [
      motionMetadata(),
      checkComposition(),
      ...(mode === "motion-remote" ? [motionShared()] : []),
    ],
  }),
);

function motionMetadata(): Plugin {
  const file = new URL("motion-metadata.html", import.meta.url);
  return {
    name: "od:motion-metadata",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html
          .replace('<html lang="en"', '<html lang="zh-CN"')
          .replace("<title>OpenDesign</title>", readFileSync(file, "utf8").trimEnd());
      },
    },
  };
}

function checkComposition(): Plugin {
  const peers = new Map<string, string>();
  for (const name of shell.resolve?.dedupe ?? []) {
    const manifest = findPackageJSON(name, import.meta.url);
    if (!manifest) throw new Error(`Cannot resolve shared dependency ${name} from the shell.`);
    peers.set(name, dirname(realpathSync(manifest)));
  }
  return {
    name: "od:check-motion-composition",
    apply: "build",
    generateBundle(_options, bundle) {
      const eager = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk" && chunk.isEntry) eager.add(chunk.fileName);
      }
      for (const file of eager) {
        const chunk = bundle[file];
        if (chunk?.type !== "chunk") continue;
        for (const imported of chunk.imports) eager.add(imported);
        const editor = chunk.moduleIds.find((id) =>
          /Motion(?:Editor|Studio)Host|[Ee]ditor/.test(basename(id)),
        );
        if (editor) this.error(`Editor module in first-load chunk ${file}: ${editor}`);
      }

      const checked = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of chunk.moduleIds) {
          const path = id.split("?")[0];
          if (!path || path.startsWith("\0")) continue;
          const dependency = path.split(`${sep}node_modules${sep}`).at(-1);
          for (const [name, expected] of peers) {
            if (path.startsWith(expected + sep)) checked.add(name);
            else if (dependency?.startsWith(name + sep)) {
              this.error(`Shared dependency ${name} bundled from ${path}; expected ${expected}.`);
            }
          }
        }
      }
      this.info(`Shared modules resolve from the shell: ${[...checked].toSorted().join(", ")}.`);
    },
  };
}
