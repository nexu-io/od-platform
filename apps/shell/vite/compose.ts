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
  negotiate,
  validateManifest,
  type ProductManifest,
} from "@opendesignai/contracts";
import { searchForWorkspaceRoot, type Plugin } from "vite";
import { STARTUP_ASSET, type DocumentStartup } from "../../../registry/document-startup.ts";
import { shellOffer } from "../src/shell-offer.ts";
import { lazyStyleTags } from "./lazy-styles.ts";
import { startupImportFiles } from "./startup-preload.ts";
import { composeMotionRoute } from "./motion-route-startup.ts";

const VIRTUAL_ID = "virtual:od-products";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

interface ComposedProduct {
  packageName: string;
  packageDir: string;
  manifest: ProductManifest;
  /** `<package>/<expose without ./>`, the module the shell imports to mount the product. */
  specifier: string;
}

export function composeProducts(compositionFile: string | undefined): Plugin {
  const file = compositionFile ? resolve(compositionFile) : undefined;
  const products = file ? readComposition(file) : [];
  const specifiers = new Set(products.map((product) => product.specifier));
  const entryIds = new Map<string, string>();
  const extraPreloads = new Map<string, string>();
  const standalone = shellOffer();
  const connected = shellOffer("/product-service");
  const startupCandidates = products.flatMap((product) => {
    const needsService = !negotiate(product.manifest, standalone).load;
    return needsService && !negotiate(product.manifest, connected).load
      ? []
      : [{ ...product, needsService }];
  });
  let building = false;
  return {
    name: "od:compose-products",
    config(config, { command }) {
      building = command === "build";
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
      const entries = products.map(({ packageName, manifest, specifier }) => {
        const metadata = building
          ? `...${JSON.stringify(withoutStartupMarkup(manifest))}`
          : `manifest: ${JSON.stringify(manifest)}`;
        return (
          `  { packageName: ${JSON.stringify(packageName)}, ${metadata}, ` +
          `load: () => import(${JSON.stringify(specifier)}) },`
        );
      });
      return `export const packageProducts = [\n${entries.join("\n")}\n];\n`;
    },
    async buildStart() {
      if (!building || !file) return;
      entryIds.clear();
      for (const { manifest, specifier } of startupCandidates) {
        const path = await this.resolve(specifier, file);
        if (path) entryIds.set(manifest.name, path.id);
      }
      extraPreloads.clear();
      for (const { manifest, packageName } of startupCandidates) {
        const app = manifest.od.app;
        for (const expose of app?.preload ?? []) {
          if (expose === app?.mount.expose) continue;
          const specifier = `${packageName}/${expose.slice(2)}`;
          const path = await this.resolve(specifier, file);
          if (!path || path.external) this.error(`${packageName}: cannot bundle preload ${expose}`);
          extraPreloads.set(
            specifier,
            this.emitFile({ type: "chunk", id: path.id, preserveSignature: "exports-only" }),
          );
        }
      }
    },
    transformIndexHtml(_html, { bundle }) {
      if (bundle) return lazyStyleTags(bundle, entryIds);
    },
    generateBundle: {
      order: "post",
      async handler(_options, bundle) {
        if (!file) return;
        const startup: DocumentStartup = {};
        for (const { manifest, packageName, needsService } of startupCandidates) {
          const app = manifest.od.app;
          const loading = app?.loading?.version === "1" ? app.loading : undefined;
          const preload: string[] = [];
          for (const expose of app?.preload ?? []) {
            const specifier = `${packageName}/${expose.slice(2)}`;
            const reference = extraPreloads.get(specifier);
            if (reference) {
              preload.push(`/${this.getFileName(reference)}`);
              continue;
            }
            const path = await this.resolve(specifier, file);
            const imports = path && startupImportFiles(bundle, path.id);
            if (!imports) this.error(`${packageName}: no emitted chunk for preload ${expose}`);
            preload.push(...imports.map((asset) => `/${asset}`));
          }
          const explore = composeMotionRoute(file, packageName, bundle, preload);
          startup[manifest.name] = {
            preload: [...new Set(preload)],
            ...(explore && { explore }),
            ...(loading && { loading }),
            ...(needsService && { needsProductService: true as const }),
          };
        }
        if (Object.keys(startup).length > 0) {
          this.emitFile({
            type: "asset",
            fileName: STARTUP_ASSET,
            source: JSON.stringify(startup),
          });
        }
      },
    },
  };
}

function withoutStartupMarkup(manifest: ProductManifest) {
  const app = manifest.od.app;
  if (!app?.loading) return { manifest };
  const { loading, ...mount } = app;
  return {
    manifest: { ...manifest, od: { ...manifest.od, app: mount } },
    ...(loading.providesHeader && { providesHeader: true }),
  };
}

function readComposition(file: string): ComposedProduct[] {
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
    return {
      packageName,
      packageDir,
      manifest: valid,
      specifier: `${packageName}/${expose.slice(2)}`,
    };
  });
}
