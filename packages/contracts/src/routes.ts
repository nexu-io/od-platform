/**
 * Routes: the entry points a product lists in `od.app.routes`, and how the shell picks one for
 * a URL and derives the `basePath` it mounts the product with.
 *
 * Default rule, pending owner confirmation (docs/contract.md §1.2): every route entry is
 * mounted on its own; its `basePath` is the static prefix of its path (the segments before
 * the first parameter); when prefixes overlap, the longest one wins.
 */
import { isPlainObject } from "./json.ts";
import type { ProductManifest, ProductRoute } from "./manifest.ts";

/** Mount entry versions this package understands. A route with another `mount` is skipped. */
export const MOUNT_ENTRY_VERSIONS: readonly string[] = ["1"];

/**
 * Entry points whose version this host does not know, as dotted paths (`od.app.routes[1]`).
 * The host ignores just those; the rest of the manifest loads.
 */
export function unknownEntryPoints(value: unknown): string[] {
  if (!isPlainObject(value) || !isPlainObject(value.od) || !isPlainObject(value.od.app)) return [];
  const routes = value.od.app.routes;
  if (!Array.isArray(routes)) return [];
  const unknown: string[] = [];
  routes.forEach((route: unknown, index) => {
    const mount = isPlainObject(route) ? route.mount : undefined;
    if (typeof mount !== "string" || !MOUNT_ENTRY_VERSIONS.includes(mount)) {
      unknown.push(`od.app.routes[${index}]`);
    }
  });
  return unknown;
}

/** The routes a host can mount: those with a mount version in `MOUNT_ENTRY_VERSIONS`. */
export function mountableRoutes(manifest: ProductManifest): ProductRoute[] {
  return (manifest.od.app?.routes ?? []).filter((route) =>
    MOUNT_ENTRY_VERSIONS.includes(route.mount),
  );
}

/**
 * The static prefix of a route path: its segments before the first `:param` or `*`.
 * `/editor/:projectId` → `/editor`; `/studios/game` → `/studios/game`; `/*` → `/`.
 */
export function routeBasePath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split("/").slice(1)) {
    if (segment === "" || segment === "*" || segment.startsWith(":")) break;
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

export interface RouteMatch<R extends { path: string }> {
  route: R;
  /** The `basePath` the shell mounts the route with. */
  basePath: string;
}

/**
 * The route that owns `pathname`: the one whose static prefix is the longest prefix of it,
 * on segment boundaries; the first listed wins a tie. Pass routes from several products
 * (with extra fields of your own) to resolve overlaps between them, e.g. Game's
 * `/studios/game` against Motion's `/studios/:studioId`. Null when no route matches.
 */
export function matchRoute<R extends { path: string }>(
  routes: readonly R[],
  pathname: string,
): RouteMatch<R> | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  let best: RouteMatch<R> | null = null;
  for (const route of routes) {
    const basePath = routeBasePath(route.path);
    const owns = basePath === "/" || path === basePath || path.startsWith(`${basePath}/`);
    if (owns && (best === null || basePath.length > best.basePath.length)) {
      best = { route, basePath };
    }
  }
  return best;
}
