import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { normalizePath, type Rolldown } from "vite";
import { MOTION_PACKAGE } from "../../../registry/motion-delivery.ts";
import {
  motionRouteWithinBudget,
  type MotionRouteStartup,
} from "../../../registry/motion-route-startup.ts";
import { composedImplementation } from "./composed-entry.ts";

type PackageGraph = {
  schema: 1;
  entry: string;
  explore: string;
  modules: { file: string; imports: string[]; css: string[] }[];
};

const fileName = (file: string, ext: string) =>
  typeof file === "string" && /^[\w.-]+$/.test(file) && file.endsWith(ext);

function packageGraph(composition: string, packageName: string) {
  if (packageName !== MOTION_PACKAGE) return;
  const require = createRequire(composition);
  let path;
  try {
    path = require.resolve(`${packageName}/explore-startup.json`);
  } catch {
    // fail-open: Older packages did not expose route metadata.
    return;
  }
  const { graph } = JSON.parse(readFileSync(path, "utf8")) as { graph?: PackageGraph };
  if (!graph) return;
  if (
    graph.schema !== 1 ||
    !fileName(graph.entry, ".js") ||
    !fileName(graph.explore, ".js") ||
    !Array.isArray(graph.modules) ||
    graph.modules.length > 500
  ) {
    throw new Error("Invalid Motion package route metadata");
  }
  const modules = new Set(graph.modules.map(({ file }) => file));
  if (
    !modules.has(graph.entry) ||
    !modules.has(graph.explore) ||
    modules.size !== graph.modules.length ||
    !graph.modules.every(
      ({ file, imports, css }) =>
        fileName(file, ".js") &&
        Array.isArray(imports) &&
        imports.every((dependency) => modules.has(dependency)) &&
        Array.isArray(css) &&
        css.every((style) => fileName(style, ".css")),
    )
  )
    throw new Error("Invalid Motion package static graph");
  return { graph, directory: dirname(path) };
}

export function composeMotionRoute(
  composition: string,
  packageName: string,
  bundle: Rolldown.OutputBundle,
  preload: readonly string[],
): MotionRouteStartup | undefined {
  const source = packageGraph(composition, packageName);
  if (!source) return;
  const { graph, directory } = source;
  const chunks = Object.values(bundle).filter((output) => output.type === "chunk");
  const find = (file: string) =>
    chunks.find((chunk) => chunk.facadeModuleId === normalizePath(resolve(directory, file)));
  const mount = find(graph.entry);
  const explore = find(graph.explore);
  const shell = chunks.find(
    (chunk) => chunk.isEntry && basename(chunk.facadeModuleId ?? "") === "index.html",
  );
  if (!mount || !explore || !shell)
    throw new Error("Motion route metadata does not match emitted entry points");

  const mountFiles = new Set([mount.fileName]);
  const mountStyles = new Set<string>();
  for (const file of mountFiles) {
    const chunk = bundle[file];
    if (chunk?.type !== "chunk") throw new Error(`Missing emitted chunk ${file}`);
    for (const dependency of chunk.imports) mountFiles.add(dependency);
    for (const style of chunk.viteMetadata?.importedCss ?? []) mountStyles.add(style);
  }
  if (
    mountFiles.has(explore.fileName) ||
    ![...mountFiles].some((file) => {
      const chunk = bundle[file];
      return chunk?.type === "chunk" && chunk.dynamicImports.includes(explore.fileName);
    })
  )
    throw new Error("Explore route must be a lazy import of Motion mount");

  const mountPreload = preload.find((path) => mountFiles.has(path.slice(1)));
  if (!mountPreload) throw new Error("Missing composed mount preload for Motion route");

  const graphDepth = new Map([
    [mount.fileName, 0],
    [explore.fileName, 0],
  ]);
  const routeFiles = new Map<string, number>();
  for (const [file, depth] of graphDepth) {
    const chunk = bundle[file];
    if (chunk?.type !== "chunk") throw new Error(`Missing emitted route chunk ${file}`);
    routeFiles.set(file, depth);
    for (const dependency of chunk.imports) {
      if (!graphDepth.has(dependency)) graphDepth.set(dependency, depth + 1);
    }
    for (const style of chunk.viteMetadata?.importedCss ?? []) {
      if (!routeFiles.has(style)) routeFiles.set(style, depth + 1);
    }
  }
  const assets = [...routeFiles].map(([file, depth]) => {
    const output = bundle[file];
    if (!output) throw new Error(`Missing route asset ${file}`);
    const content = output.type === "chunk" ? output.code : output.source;
    return {
      path: `/${file}`,
      bytes: Buffer.byteLength(content),
      gzipBytes: gzipSync(content, { level: 9 }).byteLength,
      depth,
      routeOnly: !mountFiles.has(file) && !mountStyles.has(file),
    };
  });
  const editor = editorChunks(chunks, directory, mountFiles);
  const startup: MotionRouteStartup = {
    ...(editor && { editor }),
    schema: 1,
    shellEntry: `/${shell.fileName}`,
    mount: `/${mount.fileName}`,
    mountPreload,
    explore: `/${explore.fileName}`,
    explorePreload: `/${composedImplementation(bundle, explore, normalizePath(resolve(directory, graph.explore))).fileName}`,
    assets,
  };
  if (!motionRouteWithinBudget(startup))
    throw new Error(
      `Motion Explore static closure exceeds startup budget (${assets.length} assets, ${assets.reduce((total, asset) => total + asset.gzipBytes, 0)} gzip bytes)`,
    );
  return startup;
}

function editorChunks(chunks: Rolldown.OutputChunk[], directory: string, mountFiles: Set<string>) {
  const packageDir = normalizePath(directory);
  const fromPackage = (pattern: RegExp) => {
    const matches = chunks.filter((chunk) =>
      chunk.moduleIds.some(
        (id) => normalizePath(dirname(id)) === packageDir && pattern.test(basename(id)),
      ),
    );
    return matches.length === 1 ? matches[0] : undefined;
  };
  const mount = fromPackage(/^motionMount-[\w-]+\.js$/u);
  if (!mount || !mountFiles.has(mount.fileName)) return;
  const styles = [...(mount.viteMetadata?.importedCss ?? [])];
  const [style] = styles;
  if (!style || styles.length !== 1) return;
  const core = fromPackage(/^studioEditorCore-[\w-]+\.js$/u);
  return {
    mount: `/${mount.fileName}`,
    style: `/${style}`,
    ...(core &&
      !mountFiles.has(core.fileName) && {
        core: { path: `/${core.fileName}`, bytes: Buffer.byteLength(core.code) },
      }),
  };
}
