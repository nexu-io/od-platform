import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import type { Plugin } from "vite";
import {
  SHARED_BUILD_FILE,
  sharedPackage,
  sharedSpecifiers,
  type SharedSpecifier,
} from "../../../registry/motion-delivery.ts";

import { startupHints } from "./motion-host-startup.ts";
import { shellOffer } from "../src/shell-offer.ts";

const prefix = "\0od-motion-shared:";
const require = createRequire(import.meta.url);

export function motionShared(): Plugin {
  const versions = new Map<string, string>();
  const refs = new Map<SharedSpecifier, string>();
  return {
    name: "od:motion-shared",
    apply: "build",
    buildStart() {
      for (const specifier of sharedSpecifiers) {
        const pkg = sharedPackage(specifier);
        if (!versions.has(pkg)) {
          const path = findPackageJSON(pkg, import.meta.url);
          if (!path) this.error(`Cannot resolve ${pkg} for the Motion import map`);
          const { version } = JSON.parse(readFileSync(path, "utf8")) as { version: string };
          versions.set(pkg, version);
        }
        refs.set(
          specifier,
          this.emitFile({
            type: "chunk",
            id: prefix + specifier,
            name: `od-shared-${specifier.replace(/[^a-z0-9-]+/g, "-")}`,
            preserveSignature: "strict",
          }),
        );
      }
    },
    resolveId(id) {
      if (id.startsWith(prefix)) return id;
    },
    async load(id) {
      if (!id.startsWith(prefix)) return;
      const specifier = id.slice(prefix.length);
      const resolved = await this.resolve(
        specifier,
        new URL("../src/main.tsx", import.meta.url).pathname,
      );
      if (!resolved) this.error(`Cannot resolve Motion singleton ${specifier}`);
      const target = JSON.stringify(resolved.id);
      if (!/^react(?:-dom)?(?:\/|$)/.test(specifier)) return `export * from ${target};`;
      const names = Object.keys(require(specifier) as object).filter((key) =>
        /^[A-Za-z_$][\w$]*$/.test(key),
      );
      return `import value from ${target}; export default value; export const { ${names.join(", ")} } = value;`;
    },
    // Vite rewrites dynamic-import preload markers during generateBundle.
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const entries = new Map([...refs].map(([name, ref]) => [name, this.getFileName(ref)]));
        const imports = Object.fromEntries(
          [...entries].map(([specifier, file]) => [
            specifier,
            { url: `/${file}`, version: versions.get(sharedPackage(specifier)) },
          ]),
        );
        const sources = new Set(entries.values());
        const hashes = new Map<string, string>();
        for (const file of sources) {
          const chunk = bundle[file];
          if (chunk?.type !== "chunk") this.error(`Missing shared module ${file}`);
          hashes.set(`/${file}`, createHash("sha256").update(chunk.code).digest("hex"));
          for (const dependency of [...chunk.imports, ...chunk.dynamicImports]) {
            if (bundle[dependency]?.type !== "chunk")
              this.error(`Missing shared dependency ${dependency}`);
            sources.add(dependency);
          }
        }
        const startup = startupHints(bundle, entries);
        if (!startup) this.warn("Motion host startup hints unavailable or over budget");
        const body = {
          schema: 1,
          imports,
          startup,
          files: Object.fromEntries([...hashes].toSorted()),
          offers: { connected: shellOffer("/"), standalone: shellOffer() },
        };
        const fingerprint = createHash("sha256").update(JSON.stringify(body)).digest("hex");
        this.emitFile({
          type: "asset",
          fileName: SHARED_BUILD_FILE,
          source: JSON.stringify({ ...body, fingerprint }),
        });
      },
    },
  };
}
