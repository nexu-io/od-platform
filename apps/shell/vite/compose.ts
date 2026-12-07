/**
 * Build-time composition (B4's loading mode): product packages listed in a composition file
 * become part of the shell's build. The shell's code imports only `virtual:od-products`, which
 * this plugin generates; with no composition file it is an empty list, so the shell builds and
 * starts with no product at all.
 *
 * The composition file is JSON, `{ "products": ["<package>", …] }`, named by `OD_COMPOSE`.
 * Each package is resolved from the file's directory and must export its manifest as
 * `<package>/open-design.json` and its mount module under the subpath `od.app.mount.expose`
 * names (`./App` → `<package>/App`): the same name a module federation remote exposes (B7).
 */
import { readFileSync, realpathSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  MANIFEST_FILE_NAME,
  validateManifest,
  type ProductManifest,
} from "@opendesignai/contracts";
import { searchForWorkspaceRoot, type Plugin } from "vite";

const VIRTUAL_ID = "virtual:od-products";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

interface ComposedProduct {
  packageName: string;
  packageDir: string;
  manifest: ProductManifest;
  /** `<package>/<expose without ./>`, the module the shell imports to mount the product. */
  specifier: string;
  stream?: { expose: string; specifier: string };
}

export function composeProducts(
  compositionFile: string | undefined,
  { server = false, stream: streamEnabled = false } = {},
): Plugin {
  const file = compositionFile ? resolve(compositionFile) : undefined;
  const products = file ? readComposition(file, server, streamEnabled) : [];
  const specifiers = new Set(
    products.flatMap(({ specifier, stream }) =>
      stream ? [specifier, stream.specifier] : [specifier],
    ),
  );
  return {
    name: "od:compose-products",
    config(config, { command }) {
      if (command !== "serve" || products.length === 0) return;
      const allow = new Set(products.map(({ packageDir }) => packageDir));
      if (!config.server?.fs?.allow) {
        allow.add(searchForWorkspaceRoot(resolve(config.root ?? ".")));
      }
      return {
        optimizeDeps: { exclude: products.map(({ packageName }) => packageName) },
        server: { fs: { allow: [...allow] } },
      };
    },
    resolveId(source, importer) {
      if (source === VIRTUAL_ID) return RESOLVED_ID;
      // The product modules resolve from the composition file, not from the shell package.
      if (file && importer === RESOLVED_ID && specifiers.has(source)) {
        return this.resolve(source, file, { skipSelf: true });
      }
      return null;
    },
    load(id) {
      if (id !== RESOLVED_ID) return null;
      const entries = products.map(({ packageName, manifest, specifier, stream }) => {
        const mount = server
          ? '() => Promise.reject(new Error("Product mount is client-only"))'
          : `() => import(${JSON.stringify(specifier)})`;
        const view = stream
          ? `, stream: { expose: ${JSON.stringify(stream.expose)}, load: () => import(${JSON.stringify(stream.specifier)}) }`
          : "";
        return `  { packageName: ${JSON.stringify(packageName)}, manifest: ${JSON.stringify(manifest)}, load: ${mount}${view} },`;
      });
      return `export const packageProducts = [\n${entries.join("\n")}\n];\n`;
    },
  };
}

function readComposition(file: string, server: boolean, streamEnabled: boolean): ComposedProduct[] {
  const composition: unknown = JSON.parse(readFileSync(file, "utf8"));
  const packages = (composition as { products?: unknown }).products;
  if (!Array.isArray(packages) || !packages.every((name) => typeof name === "string")) {
    throw new Error(`${file}: expected { "products": ["<package>", …] }`);
  }
  const require = createRequire(file);
  const seen = new Map<string, string>();
  return packages.map((packageName: string) => {
    const manifestPath = require.resolve(`${packageName}/${MANIFEST_FILE_NAME}`);
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    const problems = validateManifest(manifest);
    if (problems.length > 0) {
      const lines = problems.map((p) => `  ${p.path || "(root)"}: ${p.message}`).join("\n");
      throw new Error(`${packageName}: invalid ${MANIFEST_FILE_NAME}\n${lines}`);
    }
    const valid = manifest as ProductManifest;
    const expose = valid.od.app?.mount.expose;
    if (!expose) throw new Error(`${packageName}: the manifest has no od.app.mount`);
    const other = seen.get(valid.name);
    if (other) throw new Error(`${packageName} and ${other} are both named ${valid.name}`);
    seen.set(valid.name, packageName);
    const packageFile = findPackageJSON(pathToFileURL(manifestPath).href) ?? manifestPath;
    const packageDir = dirname(realpathSync(packageFile));
    const app = valid.od.app;
    const entry = server ? app?.server : app?.hydrate;
    const stream =
      streamEnabled &&
      entry?.version === "1" &&
      app?.server?.version === "1" &&
      app.hydrate?.version === "1"
        ? { expose: entry.expose, specifier: `${packageName}/${entry.expose.slice(2)}` }
        : undefined;
    return {
      ...(stream && { stream }),
      packageName,
      packageDir,
      manifest: valid,
      specifier: `${packageName}/${expose.slice(2)}`,
    };
  });
}
