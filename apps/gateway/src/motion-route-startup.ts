import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  MOTION_ROUTE_BUDGET,
  motionRouteHints,
  motionRouteWithinBudget,
  type MotionRouteStartup,
} from "../../../registry/motion-route-startup.ts";
import type { Redirect } from "../../../registry/shell-routes.ts";
import type { PublishedRegistry } from "./registry.ts";

const assetPath = /^\/assets\/[\w@.-]+-[\w-]{8}\.(?:js|css)$/;

function matchesExplore(location: URL, registry: PublishedRegistry, redirect: Redirect | null) {
  const query = location.searchParams;
  if (
    ["page", "project", "session", "template"].some((name) => query.has(name)) ||
    query.get("templates") === "1" ||
    query.get("hostChrome") === "1"
  )
    return false;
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
  for (const item of graph.assets) {
    if (
      !item ||
      typeof item.path !== "string" ||
      !assetPath.test(item.path) ||
      paths.has(item.path) ||
      typeof item.routeOnly !== "boolean" ||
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
  }
  return (
    paths.has(graph.mount) &&
    paths.has(graph.explore) &&
    paths.has(graph.explorePreload) &&
    paths.has(graph.mountPreload) &&
    preload.includes(graph.mountPreload) &&
    motionRouteWithinBudget(graph)
  );
}

function editorHints(graph: MotionRouteStartup, budget: "mount" | "core") {
  const editor = graph.editor;
  if (!editor) return [];
  const mount = graph.assets.find(({ path, routeOnly }) => !routeOnly && path === editor.mount);
  const style = graph.assets.find(({ path, routeOnly }) => !routeOnly && path === editor.style);
  if (!mount?.path.endsWith(".js") || !style?.path.endsWith(".css")) return [];
  const { core } = editor;
  if (
    budget === "core" &&
    core &&
    typeof core.path === "string" &&
    assetPath.test(core.path) &&
    core.path.endsWith(".js") &&
    !graph.assets.some(({ path }) => path === core.path) &&
    Number.isSafeInteger(core.bytes) &&
    core.bytes > 0
  )
    return [mount, style, core];
  return [mount, style];
}

export async function motionRouteLinks(
  graph: MotionRouteStartup | undefined,
  html: string,
  preload: string[],
  startupPath: string | undefined,
  location: URL,
  registry: PublishedRegistry,
  redirect: Redirect | null,
  editorBudget?: "mount" | "core",
) {
  const editor =
    registry.mountBase && /^\/motion\/editor\/[\w-]+\/?$/u.test(location.pathname)
      ? editorBudget
      : undefined;
  if (
    !graph ||
    !startupPath ||
    (!editor && !matchesExplore(location, registry, redirect)) ||
    !validGraph(graph, html, preload)
  )
    return [];
  const hints = editor ? editorHints(graph, editor) : motionRouteHints(graph);
  const filesToCheck = editor ? hints : graph.assets;
  const root = dirname(startupPath);
  try {
    const files = await Promise.all(
      filesToCheck.map(async ({ path, bytes }) => {
        const file = await lstat(join(root, path));
        return file.isFile() && file.size === bytes;
      }),
    );
    if (!files.every(Boolean)) return [];
  } catch {
    // fail-open: do not issue hints for assets missing from this gateway release.
    return [];
  }
  return hints
    .filter(({ path }) => !preload.includes(path) && !html.includes(`href="${path}"`))
    .map(({ path }) =>
      path.endsWith(".css")
        ? `<link rel="preload" as="style" href="${path}" crossorigin fetchpriority="low">`
        : `<link rel="modulepreload" href="${path}" crossorigin fetchpriority="low">`,
    );
}
