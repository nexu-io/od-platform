import { realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { basename, dirname, join, sep } from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import { compositionFile } from "../env.ts";
import shell from "../vite.config.ts";

export default defineConfig(
  mergeConfig(shell, {
    plugins: [resolveMotionCommonJSReact(), checkComposition()],
  }),
);

function resolveMotionCommonJSReact(): Plugin {
  const dist =
    compositionFile &&
    join(dirname(compositionFile), "node_modules/@opendesignai/motion/dist") + sep;
  return {
    name: "od:motion-commonjs-react",
    enforce: "pre",
    apply: "build",
    transform(code, id) {
      if (
        !dist ||
        !id.startsWith(dist) ||
        !/^rolldown-runtime-.*\.js$/.test(basename(id)) ||
        !code.includes("Calling `require` for")
      ) {
        return;
      }
      return `
import __odHostReact from "react";
const require = (id) => {
  if (id === "react") return __odHostReact;
  throw new Error("Unsupported Motion CommonJS dependency: " + id);
};
${code}`;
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
