import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isInAppPath } from "@opendesignai/contracts";
import {
  MOTION_ROUTE_BUDGET,
  motionRouteHints,
  type MotionRouteStartup,
} from "../../../registry/motion-route-startup.ts";
import { matchShellRedirect, type compileRedirects } from "../../../registry/shell-routes.ts";
import type { PublishedRegistry } from "./registry.ts";

const assetPath = /^\/assets\/[\w@.-]+-[\w-]{8}\.(?:js|css)$/;

function matchesExplore(
  location: URL,
  registry: PublishedRegistry,
  redirects: ReturnType<typeof compileRedirects>,
) {
  const query = location.searchParams;
  if (
    ["page", "project", "session", "template"].some((name) => query.has(name)) ||
    query.get("templates") === "1" ||
    query.get("hostChrome") === "1"
  )
    return false;
  const direct = location.pathname.split("/")[1];
  const redirect = matchShellRedirect(
    redirects,
    location,
    isInAppPath,
    registry.products.some(({ name }) => name === direct),
  );
  const path = new URL(
    redirect?.to ?? (location.pathname === "/" ? (registry.home ?? "/") : location.pathname),
    location,
  ).pathname;
  return /^\/motion\/explore(?:\/[\w-]+)?\/?$/.test(path);
}

function validGraph(graph: MotionRouteStartup, html: string, preload: string[]) {
  if (
    graph.schema !== 1 ||
    typeof graph.shellEntry !== "string" ||
    !assetPath.test(graph.shellEntry) ||
    !html.includes(`src="${graph.shellEntry}"`) ||
    !Array.isArray(graph.assets) ||
    graph.assets.length > MOTION_ROUTE_BUDGET.requests ||
    typeof graph.mount !== "string" ||
    !graph.mount.endsWith(".js") ||
    typeof graph.explore !== "string" ||
    !graph.explore.endsWith(".js") ||
    graph.mount === graph.explore
  )
    return false;
  const paths = new Set<string>();
  let bytes = 0;
  let compressed = 0;
  for (const item of graph.assets) {
    if (
      !item ||
      typeof item.path !== "string" ||
      !assetPath.test(item.path) ||
      paths.has(item.path) ||
      !Number.isSafeInteger(item.depth) ||
      item.depth < 0 ||
      item.depth > MOTION_ROUTE_BUDGET.depth ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes <= 0 ||
      !Number.isSafeInteger(item.gzipBytes) ||
      item.gzipBytes <= 0
    )
      return false;
    paths.add(item.path);
    bytes += item.bytes;
    compressed += item.gzipBytes;
  }
  return (
    paths.has(graph.mount) &&
    paths.has(graph.explore) &&
    paths.has(graph.mountPreload) &&
    preload.includes(graph.mountPreload) &&
    bytes <= MOTION_ROUTE_BUDGET.bytes &&
    compressed <= MOTION_ROUTE_BUDGET.gzipBytes
  );
}

export async function motionRouteLinks(
  graph: MotionRouteStartup | undefined,
  html: string,
  preload: string[],
  startupPath: string | undefined,
  location: URL,
  registry: PublishedRegistry,
  redirects: ReturnType<typeof compileRedirects>,
) {
  if (
    !graph ||
    !startupPath ||
    !matchesExplore(location, registry, redirects) ||
    !validGraph(graph, html, preload)
  )
    return [];
  const root = dirname(startupPath);
  try {
    const files = await Promise.all(
      graph.assets.map(async ({ path, bytes }) => {
        const file = await lstat(join(root, path));
        return file.isFile() && file.size === bytes;
      }),
    );
    if (!files.every(Boolean)) return [];
  } catch {
    // fail-open: do not issue hints for assets missing from this gateway release.
    return [];
  }
  return motionRouteHints(graph)
    .filter(({ path }) => !preload.includes(path) && !html.includes(`href="${path}"`))
    .map(({ path }) =>
      path.endsWith(".css")
        ? `<link rel="preload" as="style" href="${path}" crossorigin>`
        : `<link rel="modulepreload" href="${path}" crossorigin>`,
    );
}
