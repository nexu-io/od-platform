import { existsSync, globSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { STARTUP_ASSET, type DocumentStartup } from "../registry/document-startup.ts";
import { motionRouteHints, motionRouteWithinBudget } from "../registry/motion-route-startup.ts";

type AssetKind = "js" | "css";
type Size = { rawBytes: number; gzipBytes: number };
type Asset = Size & { file: string; kind: AssetKind };
type Manifest = Record<string, { file: string; imports?: string[]; css?: string[] }>;

const HTML_ORIGIN = "https://shell.invalid";
const MANIFEST_PATH = ".vite/manifest.json";
const CATALOG_PATH = "src/i18n/locales";

try {
  const { values } = parseArgs({
    options: {
      dir: { type: "string", default: "apps/shell/dist" },
      locale: { type: "string", default: "zh-CN" },
      "max-raw-bytes": { type: "string", default: "2359296" },
      "max-gzip-bytes": { type: "string", default: "665600" },
      "forbid-entry-pattern": { type: "string" },
      json: { type: "boolean" },
    },
  });
  const maxRaw = parseLimit("max-raw-bytes", values["max-raw-bytes"]);
  const maxGzip = parseLimit("max-gzip-bytes", values["max-gzip-bytes"]);
  const pattern = values["forbid-entry-pattern"];
  const forbidden = pattern === undefined ? undefined : new RegExp(pattern);
  const report = check(values.dir, values.locale, maxRaw, maxGzip, forbidden);

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const page = report.firstLoadProduct ? `, /${report.firstLoadProduct}` : "";
    console.log(
      `Shell first load (${report.locale}${page}, ${report.firstLoad.files.length} files)`,
    );
    const rows = [
      ["First load JS", report.firstLoad.js],
      ["First load CSS", report.firstLoad.css],
      ["First load total", report.firstLoad.total],
      ["First load limit", report.limits],
      ["Lazy JS", report.lazy.js],
      ["Lazy CSS", report.lazy.css],
      ["Lazy total", report.lazy.total],
    ] as const;
    console.log("Assets                  Raw (B)     Gzip (B)");
    for (const [label, { rawBytes, gzipBytes }] of rows) {
      console.log(
        label.padEnd(20) + String(rawBytes).padStart(11) + String(gzipBytes).padStart(13),
      );
    }
    for (const violation of report.violations) console.error(`check-first-load: ${violation}`);
  }

  if (report.violations.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`check-first-load: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

function parseLimit(name: string, value: string): number {
  const limit = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit)) {
    throw new Error(`--${name} must be a non-negative integer in bytes`);
  }
  return limit;
}

function check(dir: string, locale: string, maxRaw: number, maxGzip: number, forbidden?: RegExp) {
  const html = readFileSync(join(dir, "index.html"), "utf8");
  const manifestPath = join(dir, MANIFEST_PATH);
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}. Run pnpm build or build the shell with --manifest.`);
  }
  const manifest: Manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const catalog = `${CATALOG_PATH}/${locale}.json`;
  const entry = htmlAssets(html);
  const firstLoadFiles = new Map(entry);
  addCatalogAssets(catalog, manifest, firstLoadFiles);
  const startupPath = join(dir, STARTUP_ASSET);
  const startup: DocumentStartup = existsSync(startupPath)
    ? JSON.parse(readFileSync(startupPath, "utf8"))
    : {};
  const pages = [{ product: "", entry, files: firstLoadFiles }];
  for (const [product, { preload, explore }] of Object.entries(startup)) {
    if (preload.length === 0) continue;
    const modules = preload.map((href) => [htmlAssetPath(href), "js"] as const);
    pages.push({
      product,
      entry: new Map([...entry, ...modules]),
      files: new Map([...firstLoadFiles, ...modules]),
    });
    if (explore) {
      if (!motionRouteWithinBudget(explore))
        throw new Error("Motion Explore static closure exceeds startup budget");
      const closure = explore.assets.map(
        ({ path }) => [htmlAssetPath(path), path.endsWith(".css") ? "css" : "js"] as const,
      );
      const hints = motionRouteHints(explore).map(
        ({ path }) => [htmlAssetPath(path), path.endsWith(".css") ? "css" : "js"] as const,
      );
      pages.push({
        product: `${product}/explore`,
        entry: new Map([...entry, ...modules, ...closure]),
        files: new Map([...firstLoadFiles, ...modules, ...hints]),
      });
    }
  }
  const violations: string[] = [];
  const files = new Map(pages.flatMap((page) => [...page.files]));
  for (const path of globSync("assets/**/*.{js,mjs,css}", { cwd: dir }).toSorted()) {
    const file = path.replaceAll(sep, "/");
    if (!files.has(file)) files.set(file, file.endsWith(".css") ? "css" : "js");
  }
  const assets = new Map<string, Asset>();
  for (const [file, kind] of files) {
    const contents = readAsset(dir, file);
    if (kind === "css") {
      const occurrences = contents.toString("utf8").split("--lightningcss-").length - 1;
      if (occurrences > 0)
        violations.push(`${file} contains ${occurrences} --lightningcss- occurrences`);
    }
    assets.set(file, {
      file,
      kind,
      rawBytes: contents.length,
      gzipBytes: gzipSync(contents, { level: 9 }).length,
    });
  }

  const measured = pages.map((page) => {
    const onPage = page.product ? ` on /${page.product}` : "";
    for (const [file, kind] of page.entry) {
      if (kind !== "js" || !forbidden) continue;
      const sources = Object.keys(manifest).filter((id) => manifest[id]?.file === file);
      if ([file, ...sources].some((name) => forbidden.test(name))) {
        violations.push(`${file} matches forbidden entry pattern ${forbidden}${onPage}`);
      }
    }
    for (const [id, chunk] of Object.entries(manifest)) {
      if (
        id !== catalog &&
        id.startsWith(`${CATALOG_PATH}/`) &&
        id.endsWith(".json") &&
        (page.files.has(chunk.file) || page.entry.has(chunk.file))
      ) {
        violations.push(`${id} is in the first load alongside ${locale}${onPage}`);
      }
    }
    const firstLoad = summarize([...page.files.keys()].map((file) => assets.get(file)!));
    const { rawBytes, gzipBytes } = firstLoad.total;
    if (rawBytes > maxRaw) {
      violations.push(`First load raw size${onPage} is ${rawBytes} B, exceeding ${maxRaw} B`);
    }
    if (gzipBytes > maxGzip) {
      violations.push(`First load gzip size${onPage} is ${gzipBytes} B, exceeding ${maxGzip} B`);
    }
    return { ...page, firstLoad };
  });
  const largest = measured.reduce((previous, page) =>
    page.firstLoad.total.gzipBytes > previous.firstLoad.total.gzipBytes ? page : previous,
  );
  const lazy = [...assets.values()].filter(({ file }) => !largest.files.has(file));
  return {
    locale,
    limits: { rawBytes: maxRaw, gzipBytes: maxGzip },
    ...(largest.product && { firstLoadProduct: largest.product }),
    firstLoad: largest.firstLoad,
    lazy: summarize(lazy),
    violations,
  };
}

function htmlAssets(html: string): Map<string, AssetKind> {
  const assets = new Map<string, AssetKind>();
  let hasEntry = false;
  const tags =
    /<!--[\s\S]*?-->|<script(?=\s|>)((?:[^"'<>]|"[^"]*"|'[^']*')*)>[\s\S]*?<\/script\s*>|<link(?=\s|>)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  for (const [, script, link] of html.matchAll(tags)) {
    const text = script ?? link;
    if (text === undefined) continue;
    const attributes = new Map<string, string>();
    for (const [, name, double, single, bare] of text.matchAll(
      /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
    )) {
      if (name) attributes.set(name.toLowerCase(), double ?? single ?? bare ?? "");
    }
    const src = attributes.get("src");
    if (script !== undefined && attributes.get("type")?.toLowerCase() === "module" && src) {
      assets.set(htmlAssetPath(src), "js");
      hasEntry = true;
    }
    const href = attributes.get("href");
    if (link !== undefined && href) {
      const rel = attributes.get("rel")?.toLowerCase().split(/\s+/);
      if (rel?.includes("modulepreload")) assets.set(htmlAssetPath(href), "js");
      if (rel?.includes("stylesheet")) assets.set(htmlAssetPath(href), "css");
    }
  }
  if (!hasEntry) throw new Error("index.html has no module entry script");
  return assets;
}

function htmlAssetPath(reference: string): string {
  const url = new URL(reference, HTML_ORIGIN);
  if (url.origin !== HTML_ORIGIN)
    throw new Error(`Cannot measure external entry asset ${reference}`);
  return decodeURIComponent(url.pathname.slice(1));
}

function addCatalogAssets(catalog: string, manifest: Manifest, assets: Map<string, AssetKind>) {
  const pending = new Set([catalog]);
  for (const id of pending) {
    const chunk = manifest[id];
    if (!chunk) throw new Error(`${MANIFEST_PATH} has no chunk for ${id}`);
    assets.set(chunk.file, "js");
    for (const css of chunk.css ?? []) assets.set(css, "css");
    for (const dependency of chunk.imports ?? []) pending.add(dependency);
  }
}

function readAsset(dir: string, file: string): Buffer {
  const path = resolve(dir, file);
  const fromRoot = relative(dir, path);
  if (
    isAbsolute(file) ||
    isAbsolute(fromRoot) ||
    !fromRoot ||
    fromRoot === ".." ||
    fromRoot.startsWith(`..${sep}`)
  ) {
    throw new Error(`Invalid build asset path ${file}`);
  }
  return readFileSync(path);
}

function summarize(files: Asset[]) {
  const js: Size = { rawBytes: 0, gzipBytes: 0 };
  const css: Size = { rawBytes: 0, gzipBytes: 0 };
  for (const asset of files) {
    const size = asset.kind === "js" ? js : css;
    size.rawBytes += asset.rawBytes;
    size.gzipBytes += asset.gzipBytes;
  }
  const total = { rawBytes: js.rawBytes + css.rawBytes, gzipBytes: js.gzipBytes + css.gzipBytes };
  return { js, css, total, files };
}
